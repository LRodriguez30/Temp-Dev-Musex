// =============================================================
// MUSEX - ARCHIVERO
// =============================================================
//
// Gestor de archivos para las carpetas de Musex. Permite recorrer
// `music` y `downloads`, crear carpetas, renombrar, mover entre
// carpetas (y entre ambas raíces) y eliminar.
//
// SEGURIDAD
// ---------
// Todas las rutas llegan como (raíz, ruta relativa) y se resuelven
// componente a componente: no se admiten `..`, unidades ni nombres
// no válidos, por lo que nunca se sale de las raíces permitidas.
//
// IDENTIFICADORES
// ---------------
// El ID de una canción es un hash de su ruta (ver
// `library::scanner::create_track_id`). Mover o renombrar un archivo
// cambia su ID, así que cada operación devuelve la lista de cambios
// (`id_changes`) para que la interfaz actualice playlists, favoritos,
// historial, letras, etc. Las portadas (`covers/<id>.<ext>`) se
// renombran aquí.
// =============================================================

use std::collections::HashSet;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::filesystem::storage::Storage;
use crate::library::scanner::create_track_id;

const ROOT_MUSIC: &str = "music";
const ROOT_DOWNLOADS: &str = "downloads";

const AUDIO_EXTENSIONS: [&str; 7] = ["mp3", "wav", "flac", "ogg", "opus", "m4a", "aac"];
const IMAGE_EXTENSIONS: [&str; 4] = ["png", "jpg", "jpeg", "webp"];

/// Nombres reservados de Windows (no se pueden usar como nombre).
const RESERVED_NAMES: [&str; 22] = [
    "con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8",
    "com9", "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
];

// =============================================================
// MODELOS
// =============================================================

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveRoot {
    pub id: String,
    pub name: String,
    pub path: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveFolder {
    pub name: String,
    pub relative: String,
    pub folders: usize,
    pub files: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveFile {
    pub name: String,
    pub relative: String,
    pub size: u64,
    /// Milisegundos desde 1970 (0 si no se pudo leer).
    pub modified: u64,
    pub extension: String,
    /// "audio", "image" u "other".
    pub kind: String,
    /// Solo para audio dentro de `music`: ID que usa la biblioteca.
    pub track_id: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveListing {
    pub root: String,
    pub relative: String,
    pub parent: Option<String>,
    pub folders: Vec<ArchiveFolder>,
    pub files: Vec<ArchiveFile>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveItem {
    pub root: String,
    pub relative: String,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct IdChange {
    pub from: String,
    pub to: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveSkip {
    pub path: String,
    pub reason: String,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveReport {
    /// Elementos procesados (archivos o carpetas completas).
    pub processed: usize,

    pub skipped: Vec<ArchiveSkip>,

    /// Canciones que siguen en la biblioteca con otro ID.
    pub id_changes: Vec<IdChange>,

    /// Canciones que salieron de la biblioteca (movidas fuera de `music`
    /// o eliminadas).
    pub removed_ids: Vec<String>,

    /// Nueva ruta relativa del elemento (al renombrar).
    pub new_relative: Option<String>,
}

// =============================================================
// RAÍCES Y RUTAS
// =============================================================

#[derive(Clone)]
pub struct Layout {
    pub music: PathBuf,
    pub downloads: PathBuf,
    pub covers: PathBuf,
}

impl Layout {
    fn from_storage(storage: &Storage) -> Self {
        Self {
            music: storage.music_dir(),
            downloads: storage.downloads_dir(),
            covers: storage.covers_dir(),
        }
    }

    fn base(&self, root: &str) -> Result<&Path, String> {
        match root {
            ROOT_MUSIC => Ok(&self.music),
            ROOT_DOWNLOADS => Ok(&self.downloads),
            _ => Err("Carpeta raíz no válida.".to_string()),
        }
    }
}

/// ¿Es un nombre válido para un archivo o carpeta (en cualquier sistema)?
fn is_valid_name(name: &str) -> bool {
    if name.is_empty() || name == "." || name == ".." {
        return false;
    }

    if name.ends_with('.') || name.ends_with(' ') {
        return false;
    }

    if name
        .chars()
        .any(|c| c.is_control() || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|'))
    {
        return false;
    }

    let stem = name.split('.').next().unwrap_or("").to_lowercase();

    !RESERVED_NAMES.contains(&stem.as_str())
}

/// Resuelve (raíz, relativa) a una ruta real, componente a componente.
///
/// Se construye con `push` para que los separadores sean los del
/// sistema, igual que los del scanner: así los IDs coinciden.
fn resolve(layout: &Layout, root: &str, relative: &str) -> Result<PathBuf, String> {
    let mut path = layout.base(root)?.to_path_buf();

    for part in relative.split(['/', '\\']) {
        if part.is_empty() || part == "." {
            continue;
        }

        if !is_valid_name(part) {
            return Err(format!("Ruta no válida: «{relative}»."));
        }

        path.push(part);
    }

    Ok(path)
}

/// Ruta relativa a la raíz, con "/" como separador.
fn relative_of(base: &Path, path: &Path) -> String {
    path.strip_prefix(base)
        .map(|rest| {
            rest.components()
                .map(|c| c.as_os_str().to_string_lossy().into_owned())
                .collect::<Vec<_>>()
                .join("/")
        })
        .unwrap_or_default()
}

fn extension_of(path: &Path) -> String {
    path.extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default()
}

fn is_audio(path: &Path) -> bool {
    AUDIO_EXTENSIONS.contains(&extension_of(path).as_str())
}

fn kind_of(path: &Path) -> &'static str {
    let extension = extension_of(path);

    if AUDIO_EXTENSIONS.contains(&extension.as_str()) {
        "audio"
    } else if IMAGE_EXTENSIONS.contains(&extension.as_str()) {
        "image"
    } else {
        "other"
    }
}

fn is_hidden(name: &str) -> bool {
    name.starts_with('.') || name.eq_ignore_ascii_case("thumbs.db") || name.eq_ignore_ascii_case("desktop.ini")
}

// =============================================================
// LISTADO
// =============================================================

pub fn list(layout: &Layout, root: &str, relative: &str) -> Result<ArchiveListing, String> {
    let base = layout.base(root)?;
    let directory = resolve(layout, root, relative)?;

    if !directory.is_dir() {
        return Err("La carpeta no existe.".to_string());
    }

    let mut folders = Vec::new();
    let mut files = Vec::new();

    let entries = fs::read_dir(&directory).map_err(|error| error.to_string())?;

    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();

        if is_hidden(&name) {
            continue;
        }

        if path.is_dir() {
            let (mut inner_folders, mut inner_files) = (0usize, 0usize);

            if let Ok(inner) = fs::read_dir(&path) {
                for child in inner.flatten() {
                    let child_name = child.file_name().to_string_lossy().into_owned();

                    if is_hidden(&child_name) {
                        continue;
                    }

                    if child.path().is_dir() {
                        inner_folders += 1;
                    } else {
                        inner_files += 1;
                    }
                }
            }

            folders.push(ArchiveFolder {
                name,
                relative: relative_of(base, &path),
                folders: inner_folders,
                files: inner_files,
            });

            continue;
        }

        let metadata = entry.metadata().ok();

        let modified = metadata
            .as_ref()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);

        let kind = kind_of(&path);

        files.push(ArchiveFile {
            name,
            relative: relative_of(base, &path),
            size: metadata.map(|m| m.len()).unwrap_or(0),
            modified,
            extension: extension_of(&path),
            kind: kind.to_string(),
            track_id: (root == ROOT_MUSIC && kind == "audio").then(|| create_track_id(&path)),
        });
    }

    folders.sort_by_key(|folder| folder.name.to_lowercase());
    files.sort_by_key(|file| file.name.to_lowercase());

    let relative = relative_of(base, &directory);

    let parent = if relative.is_empty() {
        None
    } else {
        Some(
            relative
                .rsplit_once('/')
                .map(|(head, _)| head.to_string())
                .unwrap_or_default(),
        )
    };

    Ok(ArchiveListing {
        root: root.to_string(),
        relative,
        parent,
        folders,
        files,
    })
}

// =============================================================
// CREAR CARPETA
// =============================================================

pub fn create_folder(
    layout: &Layout,
    root: &str,
    relative: &str,
    name: &str,
) -> Result<String, String> {
    let name = name.trim();

    if !is_valid_name(name) {
        return Err("El nombre de la carpeta no es válido.".to_string());
    }

    let parent = resolve(layout, root, relative)?;

    if !parent.is_dir() {
        return Err("La carpeta de destino no existe.".to_string());
    }

    let folder = parent.join(name);

    if folder.exists() {
        return Err("Ya existe un elemento con ese nombre.".to_string());
    }

    fs::create_dir(&folder).map_err(|error| error.to_string())?;

    Ok(relative_of(layout.base(root)?, &folder))
}

// =============================================================
// MOVER / RENOMBRAR
// =============================================================

/// Todos los archivos de una ruta (ella misma si es un archivo).
fn collect_files(path: &Path) -> Vec<PathBuf> {
    if path.is_file() {
        return vec![path.to_path_buf()];
    }

    let mut files = Vec::new();

    if let Ok(entries) = fs::read_dir(path) {
        for entry in entries.flatten() {
            files.extend(collect_files(&entry.path()));
        }
    }

    files
}

fn copy_recursive(source: &Path, destination: &Path) -> io::Result<()> {
    if source.is_dir() {
        fs::create_dir_all(destination)?;

        for entry in fs::read_dir(source)? {
            let entry = entry?;
            copy_recursive(&entry.path(), &destination.join(entry.file_name()))?;
        }

        Ok(())
    } else {
        fs::copy(source, destination).map(|_| ())
    }
}

fn remove_any(path: &Path) -> io::Result<()> {
    if path.is_dir() {
        fs::remove_dir_all(path)
    } else {
        fs::remove_file(path)
    }
}

/// Mueve un archivo o carpeta. Si `rename` no es posible (otro
/// volumen, por ejemplo) copia y luego elimina el original.
fn move_path(source: &Path, destination: &Path) -> Result<(), String> {
    if fs::rename(source, destination).is_ok() {
        return Ok(());
    }

    if let Err(error) = copy_recursive(source, destination) {
        let _ = remove_any(destination);

        return Err(format!("No se pudo mover: {error}"));
    }

    // Si no se puede borrar el original, se conserva también la copia:
    // nunca se arriesga a perder datos.
    remove_any(source).map_err(|error| {
        format!("Se copió, pero no se pudo eliminar el original: {error}")
    })
}

/// Nombre libre en `directory`: "Nombre", "Nombre (2)", "Nombre (3)"…
fn unique_destination(directory: &Path, name: &str, is_dir: bool) -> PathBuf {
    let candidate = directory.join(name);

    if !candidate.exists() {
        return candidate;
    }

    let path = Path::new(name);

    let (stem, extension) = if is_dir {
        (name.to_string(), None)
    } else {
        (
            path.file_stem()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_else(|| name.to_string()),
            path.extension().map(|e| e.to_string_lossy().into_owned()),
        )
    };

    for number in 2.. {
        let candidate = directory.join(match &extension {
            Some(extension) => format!("{stem} ({number}).{extension}"),
            None => format!("{stem} ({number})"),
        });

        if !candidate.exists() {
            return candidate;
        }
    }

    unreachable!()
}

fn rename_cover(covers: &Path, from: &str, to: &str) {
    for extension in IMAGE_EXTENSIONS {
        let old = covers.join(format!("{from}.{extension}"));

        if old.is_file() {
            let new = covers.join(format!("{to}.{extension}"));

            let _ = fs::remove_file(&new);
            let _ = fs::rename(&old, &new);
        }
    }
}

fn remove_covers(covers: &Path, id: &str) {
    for extension in IMAGE_EXTENSIONS {
        let _ = fs::remove_file(covers.join(format!("{id}.{extension}")));
    }
}

/// Al llevar una canción de `downloads` a `music`, su portada (el
/// `.jpg` que deja yt-dlp junto al audio) pasa a la carpeta de portadas.
fn import_sidecar_cover(covers: &Path, old_audio: &Path, new_id: &str) {
    for extension in IMAGE_EXTENSIONS {
        let sidecar = old_audio.with_extension(extension);

        if sidecar.is_file() {
            let target = covers.join(format!("{new_id}.{extension}"));

            if !target.exists() && fs::copy(&sidecar, &target).is_ok() {
                let _ = fs::remove_file(&sidecar);
            }

            return;
        }
    }
}

/// Lleva `source` a `destination` y actualiza IDs y portadas.
fn relocate(
    layout: &Layout,
    source_root: &str,
    source: &Path,
    target_root: &str,
    destination: &Path,
    report: &mut ArchiveReport,
) -> Result<(), String> {
    // Archivos afectados, antes de mover.
    let before: Vec<PathBuf> = collect_files(source)
        .into_iter()
        .filter(|file| is_audio(file))
        .collect();

    move_path(source, destination)?;

    for old in before {
        let relative = old.strip_prefix(source).unwrap_or(Path::new(""));

        let new = if relative.as_os_str().is_empty() {
            destination.to_path_buf()
        } else {
            destination.join(relative)
        };

        match (source_root, target_root) {
            (ROOT_MUSIC, ROOT_MUSIC) => {
                let from = create_track_id(&old);
                let to = create_track_id(&new);

                if from != to {
                    rename_cover(&layout.covers, &from, &to);

                    report.id_changes.push(IdChange { from, to });
                }
            }

            (ROOT_MUSIC, _) => {
                report.removed_ids.push(create_track_id(&old));
            }

            (_, ROOT_MUSIC) => {
                import_sidecar_cover(&layout.covers, &old, &create_track_id(&new));
            }

            _ => {}
        }
    }

    report.processed += 1;

    Ok(())
}

pub fn move_items(
    layout: &Layout,
    items: &[ArchiveItem],
    target_root: &str,
    target_relative: &str,
) -> Result<ArchiveReport, String> {
    let target_dir = resolve(layout, target_root, target_relative)?;

    if !target_dir.is_dir() {
        return Err("La carpeta de destino no existe.".to_string());
    }

    let mut report = ArchiveReport::default();
    let mut handled: HashSet<PathBuf> = HashSet::new();

    for item in items {
        let skip = |report: &mut ArchiveReport, reason: &str| {
            report.skipped.push(ArchiveSkip {
                path: item.relative.clone(),
                reason: reason.to_string(),
            });
        };

        if item.relative.split(['/', '\\']).all(str::is_empty) {
            skip(&mut report, "No se puede mover una carpeta raíz.");
            continue;
        }

        let source = match resolve(layout, &item.root, &item.relative) {
            Ok(path) => path,
            Err(error) => {
                skip(&mut report, &error);
                continue;
            }
        };

        if !source.exists() {
            skip(&mut report, "El elemento ya no existe.");
            continue;
        }

        if !handled.insert(source.clone()) {
            continue;
        }

        if source.is_dir() && target_dir.starts_with(&source) {
            skip(&mut report, "No se puede mover una carpeta dentro de sí misma.");
            continue;
        }

        if source.parent() == Some(target_dir.as_path()) {
            skip(&mut report, "Ya está en esa carpeta.");
            continue;
        }

        let Some(name) = source.file_name().map(|n| n.to_string_lossy().into_owned()) else {
            skip(&mut report, "Nombre no válido.");
            continue;
        };

        let destination = unique_destination(&target_dir, &name, source.is_dir());

        if let Err(error) = relocate(
            layout,
            &item.root,
            &source,
            target_root,
            &destination,
            &mut report,
        ) {
            skip(&mut report, &error);
        }
    }

    Ok(report)
}

pub fn rename_item(
    layout: &Layout,
    root: &str,
    relative: &str,
    new_name: &str,
) -> Result<ArchiveReport, String> {
    let new_name = new_name.trim();

    if !is_valid_name(new_name) {
        return Err("El nombre no es válido.".to_string());
    }

    if relative.split(['/', '\\']).all(str::is_empty) {
        return Err("No se puede renombrar una carpeta raíz.".to_string());
    }

    let source = resolve(layout, root, relative)?;

    if !source.exists() {
        return Err("El elemento ya no existe.".to_string());
    }

    let parent = source
        .parent()
        .ok_or("No se pudo determinar la carpeta del elemento.")?;

    let destination = parent.join(new_name);

    if destination == source {
        return Err("El nombre es el mismo.".to_string());
    }

    // En Windows un cambio solo de mayúsculas apunta al mismo archivo.
    let only_case_change = destination.to_string_lossy().to_lowercase()
        == source.to_string_lossy().to_lowercase();

    if destination.exists() && !only_case_change {
        return Err("Ya existe un elemento con ese nombre.".to_string());
    }

    let mut report = ArchiveReport::default();

    relocate(layout, root, &source, root, &destination, &mut report)?;

    report.new_relative = Some(relative_of(layout.base(root)?, &destination));

    Ok(report)
}

// =============================================================
// ELIMINAR
// =============================================================

pub fn delete_items(layout: &Layout, items: &[ArchiveItem]) -> Result<ArchiveReport, String> {
    let mut report = ArchiveReport::default();

    for item in items {
        if item.relative.split(['/', '\\']).all(str::is_empty) {
            report.skipped.push(ArchiveSkip {
                path: item.relative.clone(),
                reason: "No se puede eliminar una carpeta raíz.".to_string(),
            });

            continue;
        }

        let source = match resolve(layout, &item.root, &item.relative) {
            Ok(path) => path,
            Err(error) => {
                report.skipped.push(ArchiveSkip {
                    path: item.relative.clone(),
                    reason: error,
                });

                continue;
            }
        };

        if !source.exists() {
            continue;
        }

        let ids: Vec<String> = if item.root == ROOT_MUSIC {
            collect_files(&source)
                .into_iter()
                .filter(|file| is_audio(file))
                .map(|file| create_track_id(&file))
                .collect()
        } else {
            Vec::new()
        };

        match remove_any(&source) {
            Ok(()) => {
                for id in &ids {
                    remove_covers(&layout.covers, id);
                }

                report.removed_ids.extend(ids);
                report.processed += 1;
            }

            Err(error) => report.skipped.push(ArchiveSkip {
                path: item.relative.clone(),
                reason: format!("No se pudo eliminar: {error}"),
            }),
        }
    }

    Ok(report)
}

// =============================================================
// COMANDOS
// =============================================================

async fn blocking<T, F>(work: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn archive_roots(storage: State<'_, Storage>) -> Vec<ArchiveRoot> {
    let layout = Layout::from_storage(&storage);

    vec![
        ArchiveRoot {
            id: ROOT_MUSIC.to_string(),
            name: "Música".to_string(),
            path: layout.music.to_string_lossy().into_owned(),
        },
        ArchiveRoot {
            id: ROOT_DOWNLOADS.to_string(),
            name: "Descargas".to_string(),
            path: layout.downloads.to_string_lossy().into_owned(),
        },
    ]
}

#[tauri::command]
pub async fn archive_list(
    root: String,
    relative: String,
    storage: State<'_, Storage>,
) -> Result<ArchiveListing, String> {
    let layout = Layout::from_storage(&storage);

    blocking(move || list(&layout, &root, &relative)).await
}

#[tauri::command]
pub async fn archive_create_folder(
    root: String,
    relative: String,
    name: String,
    storage: State<'_, Storage>,
) -> Result<String, String> {
    let layout = Layout::from_storage(&storage);

    blocking(move || create_folder(&layout, &root, &relative, &name)).await
}

#[tauri::command]
pub async fn archive_rename(
    root: String,
    relative: String,
    new_name: String,
    storage: State<'_, Storage>,
) -> Result<ArchiveReport, String> {
    let layout = Layout::from_storage(&storage);

    blocking(move || rename_item(&layout, &root, &relative, &new_name)).await
}

#[tauri::command]
pub async fn archive_move(
    items: Vec<ArchiveItem>,
    target_root: String,
    target_relative: String,
    storage: State<'_, Storage>,
) -> Result<ArchiveReport, String> {
    let layout = Layout::from_storage(&storage);

    blocking(move || move_items(&layout, &items, &target_root, &target_relative)).await
}

#[tauri::command]
pub async fn archive_delete(
    items: Vec<ArchiveItem>,
    storage: State<'_, Storage>,
) -> Result<ArchiveReport, String> {
    let layout = Layout::from_storage(&storage);

    blocking(move || delete_items(&layout, &items)).await
}

// =============================================================
// PRUEBAS
// =============================================================

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};

    use super::*;

    static COUNTER: AtomicUsize = AtomicUsize::new(0);

    /// Estructura temporal que se borra al terminar.
    struct Sandbox {
        base: PathBuf,
        layout: Layout,
    }

    impl Sandbox {
        fn new() -> Self {
            let base = std::env::temp_dir().join(format!(
                "musex-archive-{}-{}",
                std::process::id(),
                COUNTER.fetch_add(1, Ordering::SeqCst)
            ));

            let layout = Layout {
                music: base.join("music"),
                downloads: base.join("downloads"),
                covers: base.join("covers"),
            };

            for dir in [&layout.music, &layout.downloads, &layout.covers] {
                fs::create_dir_all(dir).unwrap();
            }

            Self { base, layout }
        }

        fn file(&self, root: &str, relative: &str) -> PathBuf {
            let path = resolve(&self.layout, root, relative).unwrap();

            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, b"datos").unwrap();

            path
        }

        fn cover(&self, id: &str) -> PathBuf {
            let path = self.layout.covers.join(format!("{id}.jpg"));
            fs::write(&path, b"portada").unwrap();
            path
        }
    }

    impl Drop for Sandbox {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.base);
        }
    }

    fn item(root: &str, relative: &str) -> ArchiveItem {
        ArchiveItem {
            root: root.to_string(),
            relative: relative.to_string(),
        }
    }

    #[test]
    fn rechaza_rutas_peligrosas() {
        let sandbox = Sandbox::new();

        for relative in ["../fuera", "a/../../b", "C:\\Windows", "a/b:c", "nul", "a/con.mp3"] {
            assert!(
                resolve(&sandbox.layout, ROOT_MUSIC, relative).is_err(),
                "debería rechazar {relative}"
            );
        }

        assert!(resolve(&sandbox.layout, "otra", "a").is_err());
        assert!(resolve(&sandbox.layout, ROOT_MUSIC, "Rock/Álbum 夜に駆ける/01.mp3").is_ok());
    }

    #[test]
    fn valida_nombres() {
        assert!(is_valid_name("夜に駆ける.mp3"));
        assert!(is_valid_name("Álbum (2)"));
        assert!(!is_valid_name(""));
        assert!(!is_valid_name("a/b"));
        assert!(!is_valid_name("fin."));
        assert!(!is_valid_name("COM1"));
    }

    #[test]
    fn lista_carpetas_primero_y_calcula_el_id_de_la_biblioteca() {
        let sandbox = Sandbox::new();

        let song = sandbox.file(ROOT_MUSIC, "Rock/uno.mp3");
        sandbox.file(ROOT_MUSIC, "Rock/Vivo/dos.flac");
        sandbox.file(ROOT_MUSIC, "suelta.mp3");
        sandbox.file(ROOT_MUSIC, "notas.txt");
        sandbox.file(ROOT_MUSIC, ".oculto");

        let root = list(&sandbox.layout, ROOT_MUSIC, "").unwrap();

        assert_eq!(root.parent, None);
        assert_eq!(root.folders.len(), 1);
        assert_eq!(root.folders[0].name, "Rock");
        assert_eq!(root.folders[0].folders, 1);
        assert_eq!(root.folders[0].files, 1);

        let names: Vec<_> = root.files.iter().map(|f| f.name.as_str()).collect();
        assert_eq!(names, vec!["notas.txt", "suelta.mp3"]);
        assert_eq!(root.files[0].kind, "other");
        assert_eq!(root.files[1].kind, "audio");

        let rock = list(&sandbox.layout, ROOT_MUSIC, "Rock").unwrap();

        assert_eq!(rock.parent.as_deref(), Some(""));
        assert_eq!(rock.files[0].track_id.as_deref(), Some(create_track_id(&song).as_str()));
    }

    #[test]
    fn mover_un_archivo_cambia_su_id_y_lleva_la_portada() {
        let sandbox = Sandbox::new();

        let old = sandbox.file(ROOT_MUSIC, "uno.mp3");
        let old_id = create_track_id(&old);
        sandbox.cover(&old_id);

        fs::create_dir(sandbox.layout.music.join("Pop")).unwrap();

        let report = move_items(
            &sandbox.layout,
            &[item(ROOT_MUSIC, "uno.mp3")],
            ROOT_MUSIC,
            "Pop",
        )
        .unwrap();

        let new = sandbox.layout.music.join("Pop").join("uno.mp3");
        let new_id = create_track_id(&new);

        assert!(new.is_file());
        assert!(!old.exists());
        assert_eq!(report.processed, 1);
        assert_eq!(report.id_changes, vec![IdChange { from: old_id.clone(), to: new_id.clone() }]);

        assert!(!sandbox.layout.covers.join(format!("{old_id}.jpg")).exists());
        assert!(sandbox.layout.covers.join(format!("{new_id}.jpg")).is_file());
    }

    #[test]
    fn mover_una_carpeta_recalcula_todos_los_ids_anidados() {
        let sandbox = Sandbox::new();

        let a = sandbox.file(ROOT_MUSIC, "Disco/a.mp3");
        let b = sandbox.file(ROOT_MUSIC, "Disco/Extras/b.flac");
        sandbox.file(ROOT_MUSIC, "Disco/portada.png");

        fs::create_dir(sandbox.layout.music.join("Archivo")).unwrap();

        let report = move_items(
            &sandbox.layout,
            &[item(ROOT_MUSIC, "Disco")],
            ROOT_MUSIC,
            "Archivo",
        )
        .unwrap();

        let moved = sandbox.layout.music.join("Archivo").join("Disco");

        assert_eq!(report.processed, 1);
        assert_eq!(report.id_changes.len(), 2);

        let expected = [
            (create_track_id(&a), create_track_id(&moved.join("a.mp3"))),
            (create_track_id(&b), create_track_id(&moved.join("Extras").join("b.flac"))),
        ];

        for (from, to) in expected {
            assert!(report.id_changes.contains(&IdChange { from, to }));
        }

        assert!(moved.join("portada.png").is_file());
    }

    #[test]
    fn una_colision_de_nombre_agrega_un_numero() {
        let sandbox = Sandbox::new();

        sandbox.file(ROOT_MUSIC, "uno.mp3");
        sandbox.file(ROOT_MUSIC, "Pop/uno.mp3");

        move_items(&sandbox.layout, &[item(ROOT_MUSIC, "uno.mp3")], ROOT_MUSIC, "Pop").unwrap();

        assert!(sandbox.layout.music.join("Pop").join("uno.mp3").is_file());
        assert!(sandbox.layout.music.join("Pop").join("uno (2).mp3").is_file());
    }

    #[test]
    fn rechaza_mover_una_carpeta_dentro_de_si_misma_o_a_su_misma_carpeta() {
        let sandbox = Sandbox::new();

        sandbox.file(ROOT_MUSIC, "A/B/x.mp3");

        let inside = move_items(&sandbox.layout, &[item(ROOT_MUSIC, "A")], ROOT_MUSIC, "A/B").unwrap();

        assert_eq!(inside.processed, 0);
        assert_eq!(inside.skipped.len(), 1);

        let same = move_items(&sandbox.layout, &[item(ROOT_MUSIC, "A/B")], ROOT_MUSIC, "A").unwrap();

        assert_eq!(same.processed, 0);
        assert_eq!(same.skipped[0].reason, "Ya está en esa carpeta.");

        let root = move_items(&sandbox.layout, &[item(ROOT_MUSIC, "")], ROOT_MUSIC, "A").unwrap();

        assert_eq!(root.skipped.len(), 1);
        assert!(sandbox.layout.music.join("A").join("B").join("x.mp3").is_file());
    }

    #[test]
    fn de_descargas_a_musica_importa_la_portada_del_video() {
        let sandbox = Sandbox::new();

        sandbox.file(ROOT_DOWNLOADS, "夜に駆ける.mp3");
        sandbox.file(ROOT_DOWNLOADS, "夜に駆ける.jpg");

        fs::create_dir(sandbox.layout.music.join("J-Pop")).unwrap();

        let report = move_items(
            &sandbox.layout,
            &[item(ROOT_DOWNLOADS, "夜に駆ける.mp3")],
            ROOT_MUSIC,
            "J-Pop",
        )
        .unwrap();

        let new = sandbox.layout.music.join("J-Pop").join("夜に駆ける.mp3");
        let new_id = create_track_id(&new);

        assert_eq!(report.processed, 1);
        assert!(report.id_changes.is_empty());
        assert!(new.is_file());
        assert!(sandbox.layout.covers.join(format!("{new_id}.jpg")).is_file());
        assert!(!sandbox.layout.downloads.join("夜に駆ける.jpg").exists());
    }

    #[test]
    fn sacar_musica_de_la_biblioteca_informa_los_ids_retirados() {
        let sandbox = Sandbox::new();

        let old = sandbox.file(ROOT_MUSIC, "uno.mp3");

        let report = move_items(
            &sandbox.layout,
            &[item(ROOT_MUSIC, "uno.mp3")],
            ROOT_DOWNLOADS,
            "",
        )
        .unwrap();

        assert!(report.id_changes.is_empty());
        assert_eq!(report.removed_ids, vec![create_track_id(&old)]);
        assert!(sandbox.layout.downloads.join("uno.mp3").is_file());
    }

    #[test]
    fn renombrar_cambia_el_id_y_valida_el_nombre() {
        let sandbox = Sandbox::new();

        let old = sandbox.file(ROOT_MUSIC, "viejo.mp3");
        let old_id = create_track_id(&old);
        sandbox.cover(&old_id);
        sandbox.file(ROOT_MUSIC, "existe.mp3");

        assert!(rename_item(&sandbox.layout, ROOT_MUSIC, "viejo.mp3", "a/b.mp3").is_err());
        assert!(rename_item(&sandbox.layout, ROOT_MUSIC, "viejo.mp3", "existe.mp3").is_err());

        let report = rename_item(&sandbox.layout, ROOT_MUSIC, "viejo.mp3", "夜に駆ける.mp3").unwrap();

        let new = sandbox.layout.music.join("夜に駆ける.mp3");
        let new_id = create_track_id(&new);

        assert!(new.is_file());
        assert_eq!(report.new_relative.as_deref(), Some("夜に駆ける.mp3"));
        assert_eq!(report.id_changes, vec![IdChange { from: old_id, to: new_id.clone() }]);
        assert!(sandbox.layout.covers.join(format!("{new_id}.jpg")).is_file());
    }

    #[test]
    fn eliminar_borra_el_archivo_y_su_portada_pero_no_las_raices() {
        let sandbox = Sandbox::new();

        let song = sandbox.file(ROOT_MUSIC, "Rock/uno.mp3");
        let id = create_track_id(&song);
        let cover = sandbox.cover(&id);

        let report = delete_items(
            &sandbox.layout,
            &[item(ROOT_MUSIC, "Rock"), item(ROOT_MUSIC, "")],
        )
        .unwrap();

        assert_eq!(report.processed, 1);
        assert_eq!(report.removed_ids, vec![id]);
        assert_eq!(report.skipped.len(), 1);
        assert!(!song.exists());
        assert!(!cover.exists());
        assert!(sandbox.layout.music.is_dir());
    }

    #[test]
    fn crear_carpeta_valida_y_no_duplica() {
        let sandbox = Sandbox::new();

        assert_eq!(
            create_folder(&sandbox.layout, ROOT_MUSIC, "", "Nueva").unwrap(),
            "Nueva"
        );
        assert_eq!(
            create_folder(&sandbox.layout, ROOT_MUSIC, "Nueva", "Sub").unwrap(),
            "Nueva/Sub"
        );

        assert!(create_folder(&sandbox.layout, ROOT_MUSIC, "", "Nueva").is_err());
        assert!(create_folder(&sandbox.layout, ROOT_MUSIC, "", "a/b").is_err());
        assert!(create_folder(&sandbox.layout, ROOT_MUSIC, "noexiste", "x").is_err());
    }

    #[test]
    fn la_copia_recursiva_sirve_cuando_rename_no_es_posible() {
        let sandbox = Sandbox::new();

        sandbox.file(ROOT_MUSIC, "Disco/a.mp3");
        sandbox.file(ROOT_MUSIC, "Disco/Sub/b.mp3");

        let source = sandbox.layout.music.join("Disco");
        let destination = sandbox.layout.downloads.join("Copia");

        copy_recursive(&source, &destination).unwrap();

        assert!(destination.join("a.mp3").is_file());
        assert!(destination.join("Sub").join("b.mp3").is_file());
        assert!(source.join("a.mp3").is_file());

        remove_any(&source).unwrap();

        assert!(!source.exists());
    }
}

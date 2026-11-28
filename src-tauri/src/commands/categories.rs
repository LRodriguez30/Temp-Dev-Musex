// =============================================================
// MUSEX - IMÁGENES DE CATEGORÍAS (ARTISTAS Y ÁLBUMES)
// =============================================================
//
// Busca automáticamente una imagen para un artista o un álbum
// en servicios públicos que no requieren clave (Deezer y, para
// álbumes, iTunes), la descarga y la guarda en la carpeta de
// portadas de Musex como `cat-<tipo>-<nombre>.<ext>`.
//
// También puede descargar una imagen desde una URL indicada por
// el usuario.
//
// Las imágenes se guardan en disco (no como base64) para que el
// almacenamiento del navegador no se llene.
// =============================================================

use std::time::Duration;

use serde::Deserialize;
use tauri::State;

use crate::filesystem::storage::Storage;

const USER_AGENT: &str = "Musex/0.5";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(12);
const MAX_IMAGE_BYTES: usize = 8 * 1024 * 1024;

// =============================================================
// UTILIDADES
// =============================================================

/// Codifica un texto para usarlo en una URL (sin dependencias extra).
fn encode_component(value: &str) -> String {
    let mut encoded = String::with_capacity(value.len() * 3);

    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                encoded.push(byte as char);
            }
            _ => encoded.push_str(&format!("%{byte:02X}")),
        }
    }

    encoded
}

/// Solo letras y números en minúsculas: sirve para comparar nombres.
fn comparable(value: &str) -> String {
    value
        .chars()
        .filter(|character| character.is_alphanumeric())
        .flat_map(|character| character.to_lowercase())
        .collect()
}

/// Nombre de archivo seguro a partir de un nombre cualquiera.
fn file_slug(value: &str) -> String {
    let mut slug = String::new();
    let mut last_was_dash = true;

    for character in value.chars() {
        if character.is_alphanumeric() {
            for lower in character.to_lowercase() {
                slug.push(lower);
            }
            last_was_dash = false;
        } else if !last_was_dash {
            slug.push('-');
            last_was_dash = true;
        }
    }

    let slug = slug.trim_matches('-');
    let slug: String = slug.chars().take(80).collect();

    if slug.is_empty() {
        "sin-nombre".to_string()
    } else {
        slug
    }
}

/// Texto con el que se nombra el archivo: el slug de la categoría si
/// existe y, si no, su nombre.
fn file_key_for(name: &str, slug: Option<String>) -> String {
    slug.map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| name.to_string())
}

fn is_valid_kind(kind: &str) -> bool {
    kind == "artist" || kind == "album"
}

fn build_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .timeout(REQUEST_TIMEOUT)
        .build()
        .map_err(|error| format!("No se pudo preparar la conexión: {error}"))
}

/// Título sin la edición: "Disco (Remastered)" -> "Disco".
fn base_title(value: &str) -> &str {
    let end = value
        .find(['(', '['])
        .into_iter()
        .chain(value.find(" - "))
        .min()
        .unwrap_or(value.len());

    let base = value[..end].trim();

    if base.is_empty() {
        value
    } else {
        base
    }
}

/// ¿El nombre encontrado corresponde al buscado?
///
/// Exige el mismo nombre (ignorando mayúsculas, acentos de formato y
/// signos). Solo admite que el encontrado añada una edición entre
/// paréntesis o tras un guion, para no confundir "Queen" con
/// "Queens of the Stone Age".
fn names_match(wanted: &str, found: &str) -> bool {
    let wanted_full = comparable(wanted);
    let found_full = comparable(found);

    if wanted_full.is_empty() || found_full.is_empty() {
        return false;
    }

    if wanted_full == found_full {
        return true;
    }

    comparable(base_title(wanted)) == comparable(base_title(found))
}

// =============================================================
// DEEZER
// =============================================================

#[derive(Deserialize)]
struct DeezerList<T> {
    #[serde(default = "Vec::new")]
    data: Vec<T>,
}

#[derive(Deserialize)]
struct DeezerArtist {
    name: String,
    picture_xl: Option<String>,
    picture_big: Option<String>,
}

#[derive(Deserialize)]
struct DeezerAlbumArtist {
    name: String,
}

#[derive(Deserialize)]
struct DeezerAlbum {
    title: String,
    cover_xl: Option<String>,
    cover_big: Option<String>,
    artist: Option<DeezerAlbumArtist>,
}

/// Deezer devuelve una imagen genérica (ruta vacía) cuando no hay foto.
fn is_real_deezer_image(url: &str) -> bool {
    !url.is_empty() && !url.contains("/artist//") && !url.contains("/cover//")
}

fn artist_urls_from(list: DeezerList<DeezerArtist>, wanted: &str) -> Vec<String> {
    let mut urls = Vec::new();

    for artist in list.data.iter().filter(|a| names_match(wanted, &a.name)) {
        for url in [&artist.picture_xl, &artist.picture_big]
            .into_iter()
            .flatten()
        {
            if is_real_deezer_image(url) && !urls.contains(url) {
                urls.push(url.clone());
            }
        }

        // Solo el mejor candidato.
        if !urls.is_empty() {
            break;
        }
    }

    urls
}

fn album_urls_from(
    list: DeezerList<DeezerAlbum>,
    wanted_title: &str,
    wanted_artist: Option<&str>,
) -> Vec<String> {
    let mut urls = Vec::new();

    let candidates = list.data.iter().filter(|album| {
        if !names_match(wanted_title, &album.title) {
            return false;
        }

        match (wanted_artist, album.artist.as_ref()) {
            (Some(wanted), Some(found)) => names_match(wanted, &found.name),
            _ => true,
        }
    });

    for album in candidates {
        for url in [&album.cover_xl, &album.cover_big].into_iter().flatten() {
            if is_real_deezer_image(url) && !urls.contains(url) {
                urls.push(url.clone());
            }
        }

        if !urls.is_empty() {
            break;
        }
    }

    urls
}

async fn deezer_artist(client: &reqwest::Client, name: &str) -> Vec<String> {
    let url = format!(
        "https://api.deezer.com/search/artist?q={}&limit=5",
        encode_component(name)
    );

    let Ok(response) = client.get(&url).send().await else {
        return Vec::new();
    };

    match response.json::<DeezerList<DeezerArtist>>().await {
        Ok(list) => artist_urls_from(list, name),
        Err(_) => Vec::new(),
    }
}

async fn deezer_album(
    client: &reqwest::Client,
    title: &str,
    artist: Option<&str>,
) -> Vec<String> {
    let query = match artist {
        Some(artist) => format!("{artist} {title}"),
        None => title.to_string(),
    };

    let url = format!(
        "https://api.deezer.com/search/album?q={}&limit=8",
        encode_component(&query)
    );

    let Ok(response) = client.get(&url).send().await else {
        return Vec::new();
    };

    match response.json::<DeezerList<DeezerAlbum>>().await {
        Ok(list) => album_urls_from(list, title, artist),
        Err(_) => Vec::new(),
    }
}

// =============================================================
// ITUNES (respaldo para álbumes)
// =============================================================

#[derive(Deserialize)]
struct ItunesResponse {
    #[serde(default = "Vec::new")]
    results: Vec<ItunesItem>,
}

#[derive(Deserialize)]
struct ItunesItem {
    #[serde(rename = "collectionName")]
    collection_name: Option<String>,

    #[serde(rename = "artistName")]
    artist_name: Option<String>,

    #[serde(rename = "artworkUrl100")]
    artwork_url_100: Option<String>,
}

fn itunes_urls_from(
    response: ItunesResponse,
    wanted_title: &str,
    wanted_artist: Option<&str>,
) -> Vec<String> {
    for item in response.results {
        let (Some(name), Some(art)) = (item.collection_name, item.artwork_url_100) else {
            continue;
        };

        if !names_match(wanted_title, &name) {
            continue;
        }

        if let (Some(wanted), Some(found)) = (wanted_artist, item.artist_name.as_deref()) {
            if !names_match(wanted, found) {
                continue;
            }
        }

        // La miniatura de 100 px existe en tamaños mayores.
        return vec![art.replace("100x100bb", "1000x1000bb")];
    }

    Vec::new()
}

async fn itunes_album(
    client: &reqwest::Client,
    title: &str,
    artist: Option<&str>,
) -> Vec<String> {
    let term = match artist {
        Some(artist) => format!("{artist} {title}"),
        None => title.to_string(),
    };

    let url = format!(
        "https://itunes.apple.com/search?term={}&entity=album&limit=8",
        encode_component(&term)
    );

    let Ok(response) = client.get(&url).send().await else {
        return Vec::new();
    };

    match response.json::<ItunesResponse>().await {
        Ok(parsed) => itunes_urls_from(parsed, title, artist),
        Err(_) => Vec::new(),
    }
}

// =============================================================
// DESCARGA Y GUARDADO
// =============================================================

fn extension_for(content_type: &str) -> Option<&'static str> {
    let kind = content_type
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_lowercase();

    match kind.as_str() {
        "image/jpeg" | "image/jpg" => Some("jpg"),
        "image/png" => Some("png"),
        "image/webp" => Some("webp"),
        _ => None,
    }
}

/// Descarga una imagen y devuelve sus bytes y extensión.
async fn download_image(
    client: &reqwest::Client,
    url: &str,
) -> Result<(Vec<u8>, &'static str), String> {
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err("La dirección debe empezar por http:// o https://".to_string());
    }

    let response = client
        .get(url)
        .send()
        .await
        .map_err(|error| format!("No se pudo descargar la imagen: {error}"))?;

    if !response.status().is_success() {
        return Err(format!(
            "El servidor respondió HTTP {}.",
            response.status().as_u16()
        ));
    }

    let content_type = response
        .headers()
        .get("content-type")
        .and_then(|value| value.to_str().ok())
        .unwrap_or("")
        .to_string();

    let extension = extension_for(&content_type)
        .ok_or("La dirección no es una imagen JPG, PNG o WebP.")?;

    if let Some(length) = response.content_length() {
        if length as usize > MAX_IMAGE_BYTES {
            return Err("La imagen supera los 8 MB.".to_string());
        }
    }

    let bytes = response
        .bytes()
        .await
        .map_err(|error| format!("No se pudo leer la imagen: {error}"))?;

    if bytes.is_empty() {
        return Err("La imagen está vacía.".to_string());
    }

    if bytes.len() > MAX_IMAGE_BYTES {
        return Err("La imagen supera los 8 MB.".to_string());
    }

    Ok((bytes.to_vec(), extension))
}

/// Guarda la imagen en la carpeta de portadas y devuelve su ruta.
fn save_image(
    storage: &Storage,
    kind: &str,
    name: &str,
    bytes: &[u8],
    extension: &str,
) -> Result<String, String> {
    let base = format!("cat-{}-{}", kind, file_slug(name));

    // Elimina versiones anteriores con otra extensión.
    for old in ["jpg", "png", "webp"] {
        if old != extension {
            let _ = std::fs::remove_file(storage.cover_file(format!("{base}.{old}")));
        }
    }

    let path = storage.cover_file(format!("{base}.{extension}"));

    std::fs::write(&path, bytes)
        .map_err(|error| format!("No se pudo guardar la imagen: {error}"))?;

    Ok(path.to_string_lossy().to_string())
}

// =============================================================
// COMANDOS
// =============================================================

/// Busca y guarda automáticamente una imagen para un artista o álbum.
///
/// Devuelve la ruta del archivo guardado, o `None` si no se encontró.
#[tauri::command]
pub async fn find_category_image(
    kind: String,
    name: String,
    artist: Option<String>,
    slug: Option<String>,
    storage: State<'_, Storage>,
) -> Result<Option<String>, String> {
    if !is_valid_kind(&kind) {
        return Err("Tipo de categoría no válido.".to_string());
    }

    let name = name.trim().to_string();

    if name.is_empty() {
        return Err("El nombre no puede estar vacío.".to_string());
    }

    let artist = artist
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());

    // Clave única de la categoría para nombrar el archivo (dos álbumes
    // con el mismo título pero distinto artista no deben pisarse).
    let file_key = file_key_for(&name, slug);

    let client = build_client()?;

    let mut urls = if kind == "artist" {
        deezer_artist(&client, &name).await
    } else {
        let mut found = deezer_album(&client, &name, artist.as_deref()).await;

        if found.is_empty() {
            found = itunes_album(&client, &name, artist.as_deref()).await;
        }

        found
    };

    for url in urls.drain(..) {
        if let Ok((bytes, extension)) = download_image(&client, &url).await {
            return save_image(&storage, &kind, &file_key, &bytes, extension).map(Some);
        }
    }

    Ok(None)
}

/// Descarga una imagen desde una URL y la guarda como imagen de la categoría.
#[tauri::command]
pub async fn download_category_image(
    kind: String,
    name: String,
    url: String,
    slug: Option<String>,
    storage: State<'_, Storage>,
) -> Result<String, String> {
    if !is_valid_kind(&kind) {
        return Err("Tipo de categoría no válido.".to_string());
    }

    let name = name.trim().to_string();

    if name.is_empty() {
        return Err("El nombre no puede estar vacío.".to_string());
    }

    let file_key = file_key_for(&name, slug);

    let client = build_client()?;

    let (bytes, extension) = download_image(&client, url.trim()).await?;

    save_image(&storage, &kind, &file_key, &bytes, extension)
}

// =============================================================
// PRUEBAS
// =============================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codifica_texto_para_url() {
        assert_eq!(encode_component("Bad Bunny"), "Bad%20Bunny");
        assert_eq!(encode_component("a&b=c"), "a%26b%3Dc");
        assert_eq!(encode_component("Sigur Rós"), "Sigur%20R%C3%B3s");
        assert_eq!(encode_component("abc-_.~"), "abc-_.~");
    }

    #[test]
    fn slug_de_archivo_es_seguro() {
        assert_eq!(file_slug("Bad Bunny"), "bad-bunny");
        assert_eq!(file_slug("  ../../etc/passwd "), "etc-passwd");
        assert_eq!(file_slug("***"), "sin-nombre");
        assert_eq!(file_slug("Sigur Rós"), "sigur-rós");
        assert!(file_slug(&"a".repeat(300)).len() <= 80);
        assert!(!file_slug("a/b\\c:d").contains(['/', '\\', ':']));
    }

    #[test]
    fn la_clave_de_archivo_prefiere_el_slug() {
        assert_eq!(file_key_for("Greatest Hits", Some("greatest-hits-queen".into())), "greatest-hits-queen");
        assert_eq!(file_key_for("Greatest Hits", Some("  ".into())), "Greatest Hits");
        assert_eq!(file_key_for("Queen", None), "Queen");
    }

    #[test]
    fn compara_nombres() {
        assert!(names_match("Bad Bunny", "bad bunny"));
        assert!(names_match("Coldplay", "Coldplay "));
        assert!(names_match("Greatest Hits", "Greatest Hits (Remastered)"));
        assert!(names_match("Abbey Road", "Abbey Road - 2019 Mix"));
        assert!(names_match("(G)I-DLE", "(G)I-DLE"));
        assert!(!names_match("Queen", "Queens of the Stone Age"));
        assert!(!names_match("Greatest Hits", "Greatest Hits Vol. 2"));
        assert!(!names_match("", "algo"));
    }

    #[test]
    fn elige_imagen_de_artista_sin_aceptar_la_generica() {
        let json = r#"{"data":[
          {"name":"Otro Artista","picture_xl":"https://x/otro.jpg","picture_big":null},
          {"name":"Bad Bunny","picture_xl":"https://cdn/images/artist//1000x1000.jpg","picture_big":"https://cdn/images/artist/abc/500x500.jpg"}
        ]}"#;

        let list: DeezerList<DeezerArtist> = serde_json::from_str(json).unwrap();
        let urls = artist_urls_from(list, "Bad Bunny");

        assert_eq!(urls, vec!["https://cdn/images/artist/abc/500x500.jpg"]);
    }

    #[test]
    fn elige_album_por_titulo_y_artista() {
        let json = r#"{"data":[
          {"title":"Greatest Hits","cover_xl":"https://x/queen.jpg","cover_big":null,"artist":{"name":"Queen"}},
          {"title":"Greatest Hits","cover_xl":"https://x/abba.jpg","cover_big":null,"artist":{"name":"ABBA"}}
        ]}"#;

        let list: DeezerList<DeezerAlbum> = serde_json::from_str(json).unwrap();
        let urls = album_urls_from(list, "Greatest Hits", Some("ABBA"));

        assert_eq!(urls, vec!["https://x/abba.jpg"]);
    }

    #[test]
    fn deezer_sin_datos_no_rompe() {
        let list: DeezerList<DeezerArtist> = serde_json::from_str("{}").unwrap();
        assert!(artist_urls_from(list, "X").is_empty());
    }

    #[test]
    fn itunes_amplia_la_miniatura() {
        let json = r#"{"results":[
          {"collectionName":"Abbey Road (Remastered)","artistName":"The Beatles",
           "artworkUrl100":"https://is1/image/100x100bb.jpg"}
        ]}"#;

        let parsed: ItunesResponse = serde_json::from_str(json).unwrap();
        let urls = itunes_urls_from(parsed, "Abbey Road", Some("The Beatles"));

        assert_eq!(urls, vec!["https://is1/image/1000x1000bb.jpg"]);
    }

    #[test]
    fn reconoce_extensiones_de_imagen() {
        assert_eq!(extension_for("image/jpeg"), Some("jpg"));
        assert_eq!(extension_for("image/png; charset=binary"), Some("png"));
        assert_eq!(extension_for("IMAGE/WEBP"), Some("webp"));
        assert_eq!(extension_for("text/html"), None);
    }
}

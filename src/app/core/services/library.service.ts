// =============================================================
// MUSEX - LIBRARY SERVICE
// =============================================================
//
// Responsable de administrar la biblioteca musical local.
//
// Este servicio:
//
// - Mantiene el estado reactivo de las canciones.
// - Solicita a Rust el escaneo de la biblioteca.
// - Importa archivos externos hacia la biblioteca de Musex.
// - Administra favoritos.
// - Persiste los favoritos entre sesiones.
// - Mantiene sincronizada la cola con la biblioteca.
// - Guarda las portadas físicamente mediante Rust.
// - Recupera las portadas físicas almacenadas por Rust.
//
// Angular administra el estado de la interfaz.
// Rust administra los archivos físicos.
// =============================================================

import {
  inject,
  Injectable,
  signal
} from '@angular/core';

import {
  convertFileSrc,
  invoke
} from '@tauri-apps/api/core';

import { DEMO_TRACKS } from '../data/demo-tracks';
import { Track } from '../models/track.model';
import { IS_ANDROID } from '../platform/invoke';
import { QueueService } from './queue.service';

const FAVORITES_STORAGE_KEY =
  'musex_favorite_tracks';

/** Favoritos que llegan del escritorio (solo lectura en el teléfono). */
const REMOTE_FAVORITES_STORAGE_KEY =
  'musex_remote_favorite_tracks';

const COVERS_STORAGE_KEY =
  'musex_track_covers';

const METADATA_STORAGE_KEY =
  'musex_track_metadata';

interface EditableMetadata {
  title: string;
  artist: string;
  album: string;
  genre?: string;
}

/**
 * Edición del usuario sobre una canción. Se guarda aparte del
 * archivo (que no se toca) junto con los valores originales,
 * para poder restaurarlos.
 */
interface MetadataOverride extends EditableMetadata {
  original: EditableMetadata;
}

// =============================================================
// RESPUESTA DE RUST
// =============================================================

interface RustTrack {
  id: string;
  title: string;
  artist: string | null;
  album: string | null;
  genre: string | null;
  path: string;
  addedAt: string;
  duration: number | null;

  /**
   * Ruta física de la portada almacenada por Rust.
   *
   * Ejemplo:
   *
   * C:\Users\LART\Desktop\Musex\covers\abc123.jpg
   */
  coverPath: string | null;
}

// =============================================================
// CONFIGURACIÓN DE PORTADA
// =============================================================

interface CoverOverride {
  coverType?: 'icon' | 'image';
  coverIcon?: string;
  coverColor?: string;
  coverUrl?: string;
}

export type CoverLayer = 'url' | 'physical' | 'metadata';

// =============================================================
// SERVICE
// =============================================================

@Injectable({
  providedIn: 'root'
})
export class LibraryService {

  readonly tracks =
    signal<Track[]>(IS_ANDROID ? [] : [...DEMO_TRACKS]);

  readonly library =
    this.tracks.asReadonly();

  readonly tempTracks =
    signal<Track[]>([]);

  private readonly queueService =
    inject(QueueService);

  /**
   * Favoritos propios de este dispositivo.
   * En escritorio son los favoritos de siempre; en Android son los
   * del teléfono (pueden ser de música local o remota).
   */
  private readonly favoriteIds =
    new Set<string>();

  /**
   * Favoritos del escritorio, sincronizados hacia el teléfono.
   * Son de solo lectura: se reemplazan en cada sincronización.
   */
  private readonly remoteFavoriteIds =
    new Set<string>();

  /**
   * Último error al leer la biblioteca remota (Android).
   */
  readonly remoteError =
    signal('');

  // ===========================================================
  // CONSTRUCTOR
  // ===========================================================

  constructor() {
    this.loadFavorites();
    this.loadRemoteFavorites();
    this.restoreFavoriteState();
  }

  // ===========================================================
  // GETTERS
  // ===========================================================

  getTracks(): Track[] {
    return [...this.tracks()];
  }

  getTrack(
    trackId: string
  ): Track | undefined {
    return this.tracks().find(
      track => track.id === trackId
    );
  }

  getFavorites(): Track[] {
    return this.tracks().filter(
      track => track.favorite
    );
  }

  /** Favoritos de canciones almacenadas en este teléfono. */
  getLocalFavorites(): Track[] {
    return this.tracks().filter(
      track =>
        track.favorite &&
        (!IS_ANDROID || track.origin === 'local')
    );
  }

  /** Favoritos marcados en Musex de escritorio. */
  getRemoteFavorites(): Track[] {
    return this.tracks().filter(
      track =>
        track.remoteFavorite === true &&
        track.origin === 'remote'
    );
  }

  /** Música guardada en el teléfono (solo Android). */
  getLocalTracks(): Track[] {
    return this.tracks().filter(
      track => track.origin === 'local'
    );
  }

  /** Música del escritorio (solo Android). */
  getRemoteTracks(): Track[] {
    return this.tracks().filter(
      track => track.origin === 'remote'
    );
  }

  isFavorite(
    trackId: string
  ): boolean {
    return this.favoriteIds.has(trackId);
  }

  getLibraryCount(): number {
    return this.tracks().length;
  }

  getFavoriteCount(): number {
    return this.getFavorites().length;
  }

  // ===========================================================
  // SCAN LIBRARY
  // ===========================================================

  /**
   * Lee la biblioteca.
   *
   * - Escritorio: la carpeta Musex del PC.
   * - Android: la música remota (escritorio vinculado) y la local
   *   (carpeta Musex del teléfono), cada una marcada con su origen.
   */
  async scanLibrary(): Promise<Track[]> {

    if (!IS_ANDROID) {

      const tracks =
        await this.loadTracks('scan_library');

      this.setLibrary(tracks);

      return this.tracks();
    }

    const [remote, local] =
      await Promise.allSettled([
        this.loadTracks('scan_library', 'remote'),
        this.loadTracks('scan_local_library', 'local')
      ]);

    // Si el escritorio no responde se conserva lo último que se vio.
    const remoteTracks =
      remote.status === 'fulfilled'
        ? remote.value
        : this.getRemoteTracks();

    this.remoteError.set(
      remote.status === 'rejected'
        ? this.messageOf(remote.reason)
        : ''
    );

    const localTracks =
      local.status === 'fulfilled'
        ? local.value
        : this.getLocalTracks();

    this.setLibrary(
      this.dedupe([...remoteTracks, ...localTracks])
    );

    return this.tracks();
  }

  /**
   * Vuelve a leer solo la música del teléfono (Android).
   * Se usa después de mover o borrar archivos.
   */
  async scanLocal(): Promise<Track[]> {

    if (!IS_ANDROID) {
      return this.scanLibrary();
    }

    const local =
      await this.loadTracks('scan_local_library', 'local');

    this.setLibrary(
      this.dedupe([...this.getRemoteTracks(), ...local])
    );

    return this.tracks();
  }

  private async loadTracks(
    command: string,
    origin?: 'local' | 'remote'
  ): Promise<Track[]> {

    try {

      const scanned =
        await invoke<RustTrack[]>(command);

      const metadataOverrides =
        this.readMetadataOverrides();

      return scanned.map(track => {

        const coverOverrides =
          this.getCoverOverride(track.id);

        return {
          id: track.id,

          title:
            metadataOverrides[track.id]?.title ??
            track.title,

          artist:
            metadataOverrides[track.id]?.artist ??
            track.artist ??
            'Artista desconocido',

          album:
            metadataOverrides[track.id]?.album ??
            track.album ??
            'Youtube',

          genre:
            (metadataOverrides[track.id]
              ? metadataOverrides[track.id].genre
              : track.genre) ??
            undefined,

          duration:
            track.duration ??
            0,

          path:
            track.path,

          addedAt:
            track.addedAt,

          image:
            coverOverrides?.coverUrl ||
            this.resolveCoverPath(
              track.coverPath
            ),

          source:
            null,

          favorite:
            this.favoriteIds.has(
              track.id
            ),

          origin,

          remoteFavorite:
            origin === 'remote' || IS_ANDROID
              ? this.remoteFavoriteIds.has(track.id)
              : undefined,

          coverType:
            coverOverrides?.coverType ??
            (track.coverPath
              ? 'image'
              : undefined),

          coverIcon:
            coverOverrides?.coverIcon,

          coverColor:
            coverOverrides?.coverColor,
        
          coverUrl:
            coverOverrides?.coverUrl
        };
      });

    } catch (error) {

      console.error(
        'Error al escanear la biblioteca de Musex:',
        error
      );

      throw error;
    }
  }

  private setLibrary(tracks: Track[]): void {

    this.tracks.set(tracks);

    this.queueService.syncWithLibrary(
      tracks.map(track => track.id)
    );
  }

  /** Si un mismo ID aparece dos veces se queda con el primero. */
  private dedupe(tracks: Track[]): Track[] {

    const seen = new Set<string>();

    return tracks.filter(track => {

      if (seen.has(track.id)) {
        return false;
      }

      seen.add(track.id);

      return true;
    });
  }

  private messageOf(error: unknown): string {

    return error instanceof Error
      ? error.message
      : String(error);
  }

  // ===========================================================
  // SCAN TEMP
  // ===========================================================

  /**
   * Escanea el directorio temporal de Musex.
   *
   * Los archivos encontrados se mantienen separados de la
   * biblioteca principal porque Temp representa archivos de
   * trabajo y no música permanente.
   */
  async scanTemp(): Promise<Track[]> {

    try {

      const scannedTracks =
        await invoke<RustTrack[]>(
          'scan_temp'
        );

      const metadataOverrides =
        this.readMetadataOverrides();

      const tracks: Track[] =
        scannedTracks.map(track => {

          const coverOverrides =
            this.getCoverOverride(track.id);

          return {
            id: track.id,

            title:
              metadataOverrides[track.id]?.title ??
              track.title,

            artist:
              metadataOverrides[track.id]?.artist ??
              track.artist ??
              'Artista desconocido',

            album:
              metadataOverrides[track.id]?.album ??
              track.album ??
              'Youtube',

            genre:
              (metadataOverrides[track.id]
                ? metadataOverrides[track.id].genre
                : track.genre) ??
              undefined,

            duration:
              track.duration ??
              0,

            path:
              track.path,

            addedAt:
              track.addedAt,

            image:
              coverOverrides?.coverUrl ||
              this.resolveCoverPath(
                track.coverPath
              ),

            source:
              null,

            favorite:
              false,

            coverType:
              coverOverrides?.coverType ??
              (track.coverPath
                ? 'image'
                : undefined),

            coverIcon:
              coverOverrides?.coverIcon,

            coverColor:
              coverOverrides?.coverColor          ,
            
            coverUrl:
              coverOverrides?.coverUrl
          };
        });

      this.tempTracks.set(tracks);

      return tracks;

    } catch (error) {

      console.error(
        'Error al escanear los archivos temporales de Musex:',
        error
      );

      throw error;
    }
  }

  getTempTracks(): Track[] {
    return [...this.tempTracks()];
  }

  getTempCount(): number {
    return this.tempTracks().length;
  }

  // ===========================================================
  // RESOLVER PORTADA
  // ===========================================================

  /**
   * Convierte una ruta física devuelta por Rust
   * en una URL que el WebView de Tauri puede mostrar.
   *
   * Si no existe una portada física, utiliza la
   * portada predeterminada de Musex.
   */
  private resolveCoverPath(
    coverPath: string | null
  ): string {

    if (!coverPath) {
      return 'assets/images/default-cover.jpg';
    }

    try {

      return convertFileSrc(
        coverPath
      );

    } catch (error) {

      console.error(
        'No se pudo convertir la ruta de la portada:',
        error
      );

      return 'assets/images/default-cover.jpg';
    }
  }

  // ===========================================================
  // GUARDAR PORTADA FÍSICA
  // ===========================================================

  /**
   * Guarda físicamente una portada dentro de:
   *
   * Musex/covers/
   *
   * Rust recibe los bytes del archivo y devuelve
   * la ruta física donde fue almacenado.
   */
  async saveCover(
    trackId: string,
    file: File
  ): Promise<string> {

    if (!trackId.trim()) {
      throw new Error(
        'El ID de la canción no puede estar vacío.'
      );
    }

    if (!file) {
      throw new Error(
        'No se recibió ninguna portada.'
      );
    }

    if (!file.type.startsWith('image/')) {
      throw new Error(
        'El archivo seleccionado no es una imagen.'
      );
    }

    const extension =
      this.getImageExtension(file);

    const buffer =
      await file.arrayBuffer();

    const data =
      Array.from(
        new Uint8Array(buffer)
      );

    try {

      const coverPath =
        await invoke<string>(
          'save_cover',
          {
            trackId,
            extension,
            data
          }
        );

      // Convertir la ruta física en una URL utilizable por Tauri.
      const image =
        this.resolveCoverPath(coverPath);

      // Actualizar inmediatamente la canción en Angular.
      this.updateCover(trackId, {
        coverType: 'image',
        image
      });

      return coverPath;

    } catch (error) {

      console.error(
        'No se pudo guardar físicamente la portada:',
        error
      );

      throw error;
    }
  }

  // ===========================================================
  // EXTENSIÓN DE IMAGEN
  // ===========================================================

  private getImageExtension(
    file: File
  ): string {

    switch (file.type) {

      case 'image/png':
        return 'png';

      case 'image/jpeg':
        return 'jpg';

      case 'image/webp':
        return 'webp';

      default: {

        const fileName =
          file.name.toLowerCase();

        if (fileName.endsWith('.png')) {
          return 'png';
        }

        if (
          fileName.endsWith('.jpg') ||
          fileName.endsWith('.jpeg')
        ) {
          return 'jpg';
        }

        if (fileName.endsWith('.webp')) {
          return 'webp';
        }

        throw new Error(
          'Formato de imagen no compatible.'
        );
      }
    }
  }

  // ===========================================================
  // CAPAS DE PORTADA
  // ===========================================================

  /** Qué portadas existen para la canción (URL, físico, metadatos). */
  async getCoverLayers(
    trackId: string
  ): Promise<{ url: boolean; physical: boolean; metadata: boolean }> {

    const track = this.getTrack(trackId);

    let physical = false;
    let metadata = false;

    try {

      const result = await invoke<{
        physical: boolean;
        metadata: boolean;
      }>(
        'get_cover_layers',
        {
          trackId,
          filePath: track?.path ?? ''
        }
      );

      physical = result.physical;
      metadata = result.metadata;

    } catch (error) {

      console.error('No se pudieron comprobar las portadas:', error);
    }

    return { url: !!track?.coverUrl, physical, metadata };
  }

  /** Quita una sola capa de portada y vuelve a leer la biblioteca. */
  async removeCoverLayer(
    trackId: string,
    layer: CoverLayer
  ): Promise<void> {

    const track = this.getTrack(trackId);

    if (!track) {
      return;
    }

    if (layer === 'url') {

      this.tracks.update(tracks =>
        tracks.map(item =>
          item.id !== trackId
            ? item
            : {
              ...item,
              coverUrl: undefined,
              coverType:
                item.coverType === 'icon' ? 'icon' : undefined
            }
        )
      );

      this.saveCovers();

    } else {

      if (layer === 'physical') {
        await invoke<void>('remove_physical_cover', { trackId });
      } else {
        await invoke<void>('remove_metadata_cover', { filePath: track.path });
      }

      // Sin capa URL, ya no debe quedar guardado "tiene imagen".
      if (!track.coverUrl && track.coverType === 'image') {

        this.tracks.update(tracks =>
          tracks.map(item =>
            item.id !== trackId
              ? item
              : { ...item, coverType: undefined }
          )
        );

        this.saveCovers();
      }
    }

    await this.scanLibrary();
  }

  // ===========================================================
  // IMPORTAR TRACKS
  // ===========================================================

  async importTracks(
    paths: string[]
  ): Promise<Track[]> {

    if (paths.length === 0) {
      return this.tracks();
    }

    try {

      await invoke<string[]>(
        'import_tracks',
        { paths }
      );

      return await this.scanLibrary();

    } catch (error) {

      console.error(
        'Error al importar archivos a la biblioteca de Musex:',
        error
      );

      throw error;
    }
  }



  // ===========================================================
  // FAVORITOS
  // ===========================================================

  toggleFavorite(
    trackId: string
  ): void {

    if (this.isFavorite(trackId)) {
      this.removeFavorite(trackId);
      return;
    }

    this.addFavorite(trackId);
  }

  addFavorite(
    trackId: string
  ): void {

    const track =
      this.getTrack(trackId);

    if (!track) return;

    this.favoriteIds.add(
      trackId
    );

    this.tracks.update(
      tracks =>
        tracks.map(track =>
          track.id === trackId
            ? {
              ...track,
              favorite: true
            }
            : track
        )
    );

    this.saveFavorites();
  }

  removeFavorite(
    trackId: string
  ): void {

    this.favoriteIds.delete(
      trackId
    );

    this.tracks.update(
      tracks =>
        tracks.map(track =>
          track.id === trackId
            ? {
              ...track,
              favorite: false
            }
            : track
        )
    );

    this.saveFavorites();
  }

  /**
   * Reemplaza los favoritos del escritorio (Android).
   *
   * Son una lista aparte de los favoritos del teléfono: sincronizar
   * nunca toca los favoritos que marcaste aquí.
   */
  replaceRemoteFavorites(ids: string[]): void {

    this.remoteFavoriteIds.clear();

    ids.forEach(id => this.remoteFavoriteIds.add(id));

    this.saveRemoteFavorites();
    this.restoreFavoriteState();
  }

  // ===========================================================
  // FAVORITES STORAGE
  // ===========================================================

  private loadFavorites(): void {

    try {

      const stored =
        localStorage.getItem(
          FAVORITES_STORAGE_KEY
        );

      if (!stored) return;

      const parsed: unknown =
        JSON.parse(stored);

      if (!Array.isArray(parsed)) {
        return;
      }

      parsed
        .filter(
          (id): id is string =>
            typeof id === 'string'
        )
        .forEach(
          id =>
            this.favoriteIds.add(id)
        );

    } catch (error) {

      console.error(
        'No se pudieron cargar los favoritos de Musex:',
        error
      );
    }
  }

  private loadRemoteFavorites(): void {

    try {

      const stored =
        localStorage.getItem(
          REMOTE_FAVORITES_STORAGE_KEY
        );

      if (!stored) return;

      const parsed: unknown =
        JSON.parse(stored);

      if (!Array.isArray(parsed)) return;

      parsed
        .filter(
          (id): id is string =>
            typeof id === 'string'
        )
        .forEach(
          id =>
            this.remoteFavoriteIds.add(id)
        );

    } catch (error) {

      console.error(
        'No se pudieron cargar los favoritos del escritorio:',
        error
      );
    }
  }

  private saveRemoteFavorites(): void {

    try {

      localStorage.setItem(
        REMOTE_FAVORITES_STORAGE_KEY,
        JSON.stringify([
          ...this.remoteFavoriteIds
        ])
      );

    } catch (error) {

      console.error(
        'No se pudieron guardar los favoritos del escritorio:',
        error
      );
    }
  }

  private saveFavorites(): void {

    try {

      localStorage.setItem(
        FAVORITES_STORAGE_KEY,
        JSON.stringify([
          ...this.favoriteIds
        ])
      );

    } catch (error) {

      console.error(
        'No se pudieron guardar los favoritos de Musex:',
        error
      );
    }
  }

  private restoreFavoriteState(): void {

    this.tracks.update(
      tracks =>
        tracks.map(track => ({
          ...track,
          favorite:
            this.favoriteIds.has(
              track.id
            ),
          remoteFavorite:
            IS_ANDROID
              ? this.remoteFavoriteIds.has(track.id)
              : undefined
        }))
    );
  }

  // ===========================================================
  // TRACKS
  // ===========================================================

  addTracks(
    newTracks: Track[]
  ): void {

    if (newTracks.length === 0) {
      return;
    }

    this.tracks.update(
      tracks => [
        ...tracks,

        ...newTracks.map(track => ({
          ...track,
          favorite:
            this.favoriteIds.has(
              track.id
            )
        }))
      ]
    );
  }

  removeTrack(
    trackId: string
  ): void {

    this.tracks.update(
      tracks =>
        tracks.filter(
          track =>
            track.id !== trackId
        )
    );

    this.favoriteIds.delete(
      trackId
    );

    this.saveFavorites();
  }

  clearLibrary(): void {
    this.tracks.set([]);
  }

  // ===========================================================
  // METADATA
  // ===========================================================

  /**
   * Actualiza los datos básicos de una canción.
   *
   * Esta operación modifica únicamente el estado de Angular.
   * La ruta física, duración y demás información técnica
   * permanecen intactas.
   */
  updateMetadata(
    trackId: string,
    metadata: {
      title: string;
      artist: string;
      album: string;
      genre?: string;
    }
  ): void {

    const current =
      this.tracks().find(
        track => track.id === trackId
      );

    if (!current) {
      return;
    }

    const next: EditableMetadata = {
      title: metadata.title.trim(),
      artist: metadata.artist.trim(),
      album: metadata.album.trim(),
      genre: metadata.genre?.trim() || undefined
    };

    this.applyMetadata(trackId, next);

    // Se conservan los valores originales de la primera edición.
    const overrides = this.readMetadataOverrides();

    const original: EditableMetadata =
      overrides[trackId]?.original ?? {
        title: current.title,
        artist: current.artist,
        album: current.album,
        genre: current.genre
      };

    const unchanged =
      next.title === original.title &&
      next.artist === original.artist &&
      next.album === original.album &&
      (next.genre ?? '') === (original.genre ?? '');

    if (unchanged) {
      delete overrides[trackId];
    } else {
      overrides[trackId] = { ...next, original };
    }

    this.writeMetadataOverrides(overrides);
  }

  /**
   * Devuelve la canción a los metadatos que tenía el archivo
   * antes de que el usuario los editara.
   */
  restoreMetadata(
    trackId: string
  ): EditableMetadata | undefined {

    const overrides = this.readMetadataOverrides();

    const original = overrides[trackId]?.original;

    if (!original) {
      return undefined;
    }

    this.applyMetadata(trackId, original);

    delete overrides[trackId];

    this.writeMetadataOverrides(overrides);

    return original;
  }

  private applyMetadata(
    trackId: string,
    metadata: EditableMetadata
  ): void {

    this.tracks.update(
      tracks =>
        tracks.map(track =>
          track.id === trackId
            ? {
              ...track,
              title: metadata.title,
              artist: metadata.artist,
              album: metadata.album,
              genre: metadata.genre
            }
            : track
        )
    );
  }

  // ===========================================================
  // METADATA OVERRIDES
  // ===========================================================

  /** Ids de canciones cuyos metadatos fueron editados. */
  readonly metadataEdited = signal<ReadonlySet<string>>(
    new Set<string>(
      Object.keys(this.readMetadataOverrides())
    )
  );

  private readMetadataOverrides():
    Record<string, MetadataOverride> {

    try {

      const stored =
        localStorage.getItem(
          METADATA_STORAGE_KEY
        );

      if (!stored) {
        return {};
      }

      const parsed: unknown = JSON.parse(stored);

      return parsed && typeof parsed === 'object'
        ? parsed as Record<string, MetadataOverride>
        : {};

    } catch {

      return {};
    }
  }

  private writeMetadataOverrides(
    overrides: Record<string, MetadataOverride>
  ): void {

    try {

      localStorage.setItem(
        METADATA_STORAGE_KEY,
        JSON.stringify(overrides)
      );

    } catch (error) {

      console.error(
        'No se pudieron guardar los metadatos editados:',
        error
      );
    }

    this.metadataEdited.set(
      new Set(Object.keys(overrides))
    );
  }

  // ===========================================================
  // COVER
  // ===========================================================

  updateCover(
    trackId: string,
    cover: {
      coverType?: 'image' | 'icon';
      coverIcon?: string;
      coverColor?: string;
      image?: string;
      /** Dirección web de la portada (solo con coverType 'image'). */
      coverUrl?: string;
    }
  ): void {

    this.tracks.update(
      tracks =>
        tracks.map(track => {

          if (track.id !== trackId) {
            return track;
          }

          return {
            ...track,

            coverType:
              cover.coverType,

            coverIcon:
              cover.coverType === 'icon'
                ? cover.coverIcon
                : undefined,

            coverColor:
              cover.coverType === 'icon'
                ? cover.coverColor
                : undefined,

            // Elegir archivo o icono reemplaza la URL anterior.
            coverUrl:
              cover.coverType === 'image'
                ? cover.coverUrl
                : undefined,

            image:
              cover.coverType === 'image'
                ? (
                  cover.image ??
                  track.image
                )
                : track.image
          };
        })
    );

    this.saveCovers();
  }

  // ===========================================================
  // COVER STORAGE
  // ===========================================================

  /**
   * Guarda solamente la configuración visual de la portada.
   *
   * La imagen física NO se guarda en localStorage.
   */
  private saveCovers(): void {

    const overrides:
      Record<string, CoverOverride> = {};

    for (const track of this.tracks()) {

      if (!track.coverType) {
        continue;
      }

      overrides[track.id] = {

        coverType:
          track.coverType,

        coverIcon:
          track.coverIcon,

        coverColor:
          track.coverColor,
        
        coverUrl:
          track.coverUrl
      };
    }

    try {

      localStorage.setItem(
        COVERS_STORAGE_KEY,
        JSON.stringify(
          overrides
        )
      );

    } catch (error) {

      console.error(
        'No se pudo guardar la configuración de las portadas:',
        error
      );
    }
  }

  // ===========================================================
  // RECUPERAR CONFIGURACIÓN DE PORTADA
  // ===========================================================

  private getCoverOverride(
    trackId: string
  ): CoverOverride | undefined {

    try {

      const stored =
        localStorage.getItem(
          COVERS_STORAGE_KEY
        );

      if (!stored) {
        return undefined;
      }

      const overrides =
        JSON.parse(
          stored
        ) as Record<
          string,
          CoverOverride
        >;

      return overrides[trackId];

    } catch (error) {

      console.error(
        'No se pudo recuperar la configuración de la portada:',
        error
      );

      return undefined;
    }
  }

  // ===========================================================
  // SEARCH
  // ===========================================================

  searchTracks(
    query: string
  ): Track[] {

    const normalizedQuery =
      query
        .trim()
        .toLowerCase();

    if (!normalizedQuery) {
      return [];
    }

    return this.tracks().filter(
      track =>
        track.title
          .toLowerCase()
          .includes(normalizedQuery) ||

        track.artist
          .toLowerCase()
          .includes(normalizedQuery) ||

        track.album
          .toLowerCase()
          .includes(normalizedQuery) ||

        track.genre
          ?.toLowerCase()
          .includes(normalizedQuery)
    );
  }
}
import { Injectable, computed, inject, signal } from '@angular/core';

import {
  Category,
  CategoryImage,
  CategoryKind,
  CategoryProposal
} from '../models/category.model';
import { Track } from '../models/track.model';
import {
  IS_ANDROID,
  convertFileSrc,
  invoke
} from '../platform/invoke';
import { LibraryService } from './library.service';
import { NotificationService } from './notification.service';

const IMAGES_KEY = 'musex.categories.images.v1';
const MISSES_KEY = 'musex.categories.misses.v1';

/** Canciones por solicitud a Sense. */
const DETECT_BATCH_SIZE = 40;

/** Una búsqueda automática sin resultado no se repite durante 7 días. */
const MISS_TTL = 7 * 24 * 60 * 60 * 1000;

/** Pausa entre búsquedas de imágenes (ms). */
const IMAGE_SEARCH_GAP = 250;

/** Confianza mínima para que una propuesta venga marcada. */
const AUTO_SELECT_CONFIDENCE = 0.6;

const UNKNOWN = new Set([
  '',
  'artista desconocido',
  'album desconocido',
  'desconocido',
  'desconocida',
  'unknown',
  'unknown artist',
  'unknown album',
  'sin artista',
  'sin album',
  'sin titulo'
]);

interface DetectedTrack {
  id: string;
  title: string | null;
  artist: string | null;
  album: string | null;
  confidence: number;
}

// =============================================================
// UTILIDADES
// =============================================================

export function normalizeText(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ');
}

export function slugify(value: string): string {
  return normalizeText(value)
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
}

/** "Artista feat. Otro" -> "Artista". */
export function primaryArtist(artist: string): string {
  return artist
    .split(/\s+(?:feat\.?|ft\.?|featuring)\s+|;/i)[0]
    .trim();
}

export function isUnknown(value: string | null | undefined): boolean {
  return UNKNOWN.has(normalizeText(value ?? ''));
}

function hashText(value: string): string {

  let hash = 5381;

  for (let index = 0; index < value.length; index++) {
    hash = ((hash << 5) + hash + value.charCodeAt(index)) >>> 0;
  }

  return hash.toString(36);
}

function mostFrequent(counts: Map<string, number>): string {

  let best = '';
  let bestCount = -1;

  for (const [value, count] of counts) {
    if (count > bestCount) {
      best = value;
      bestCount = count;
    }
  }

  return best;
}

function bump(counts: Map<string, number>, value: string): void {
  counts.set(value, (counts.get(value) ?? 0) + 1);
}

function fileName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

// =============================================================
// SERVICIO
// =============================================================

/**
 * Categorías de la biblioteca: artistas y álbumes.
 *
 * - Los grupos se derivan de los metadatos de la biblioteca.
 * - Cada categoría puede tener una imagen propia: automática
 *   (Deezer / iTunes), desde una URL o un archivo del usuario.
 * - Sense puede proponer el artista, el álbum y el título limpio
 *   de las canciones con datos incompletos. Nada se aplica sin
 *   que el usuario lo confirme.
 */
@Injectable({
  providedIn: 'root'
})
export class CategoriesService {

  private readonly library = inject(LibraryService);
  private readonly notifications = inject(NotificationService);

  /** Las búsquedas automáticas y Sense solo existen en escritorio. */
  readonly canUseDesktopTools = !IS_ANDROID;

  // ===========================================================
  // GRUPOS
  // ===========================================================

  readonly artists = computed(
    () => this.group('artist', this.library.tracks())
  );

  readonly albums = computed(
    () => this.group('album', this.library.tracks())
  );

  private readonly index = computed(() => {

    const map = new Map<string, Category>();

    for (const category of [...this.artists(), ...this.albums()]) {
      map.set(category.id, category);
    }

    return map;
  });

  find(kind: CategoryKind, slug: string): Category | undefined {
    return this.index().get(`${kind}:${slug}`);
  }

  tracksOf(category: Category): Track[] {

    const byId = new Map(
      this.library.tracks().map(track => [track.id, track])
    );

    return category.trackIds
      .map(id => byId.get(id))
      .filter((track): track is Track => !!track);
  }

  private group(
    kind: CategoryKind,
    tracks: readonly Track[]
  ): Category[] {

    interface Bucket {
      names: Map<string, number>;
      artists: Map<string, number>;
      tracks: Track[];
    }

    const buckets = new Map<string, Bucket>();

    for (const track of tracks) {

      const artist = primaryArtist(track.artist ?? '');
      const album = (track.album ?? '').trim();

      let key: string;
      let display: string;

      if (kind === 'artist') {

        if (isUnknown(artist)) {
          continue;
        }

        key = normalizeText(artist);
        display = artist;

      } else {

        if (isUnknown(album)) {
          continue;
        }

        // El mismo título de álbum puede existir en varios artistas.
        key = `${normalizeText(album)}|${isUnknown(artist) ? '' : normalizeText(artist)}`;
        display = album;
      }

      let bucket = buckets.get(key);

      if (!bucket) {

        bucket = {
          names: new Map(),
          artists: new Map(),
          tracks: []
        };

        buckets.set(key, bucket);
      }

      bump(bucket.names, display);

      if (!isUnknown(artist)) {
        bump(bucket.artists, artist);
      }

      bucket.tracks.push(track);
    }

    const usedSlugs = new Set<string>();
    const categories: Category[] = [];

    for (const [key, bucket] of buckets) {

      const name = mostFrequent(bucket.names);

      const artist = kind === 'album' && bucket.artists.size > 0
        ? mostFrequent(bucket.artists)
        : undefined;

      let slug = slugify(
        kind === 'album' && artist ? `${name} ${artist}` : name
      ) || hashText(key);

      if (usedSlugs.has(slug)) {
        slug = `${slug}-${hashText(key)}`;
      }

      usedSlugs.add(slug);

      const covers: string[] = [];

      for (const track of bucket.tracks) {

        if (
          track.image &&
          !track.image.includes('default-cover') &&
          !covers.includes(track.image)
        ) {
          covers.push(track.image);
        }

        if (covers.length >= 4) {
          break;
        }
      }

      categories.push({
        id: `${kind}:${slug}`,
        kind,
        slug,
        name,
        artist,
        trackIds: bucket.tracks.map(track => track.id),
        count: bucket.tracks.length,
        duration: bucket.tracks.reduce(
          (total, track) => total + (track.duration || 0),
          0
        ),
        covers
      });
    }

    return categories.sort(
      (a, b) => a.name.localeCompare(b.name, 'es', { sensitivity: 'base' })
    );
  }

  // ===========================================================
  // IMÁGENES
  // ===========================================================

  private readonly storedImages = signal<Record<string, CategoryImage>>(
    this.readJson<Record<string, CategoryImage>>(IMAGES_KEY, {})
  );

  readonly images = this.storedImages.asReadonly();

  readonly imageJob = signal({
    running: false,
    done: 0,
    total: 0,
    found: 0
  });

  private imageJobCancelled = false;

  /** URL lista para mostrar, o null si la categoría no tiene imagen. */
  imageUrl(category: Category): string | null {

    const image = this.storedImages()[category.id];

    if (!image) {
      return null;
    }

    try {
      return `${convertFileSrc(image.path)}?v=${image.updatedAt}`;
    } catch {
      return null;
    }
  }

  hasImage(category: Category): boolean {
    return !!this.storedImages()[category.id];
  }

  clearImage(category: Category): void {

    this.storedImages.update(images => {

      const next = { ...images };
      delete next[category.id];

      return next;
    });

    this.writeJson(IMAGES_KEY, this.storedImages());
  }

  /** Imagen propia: archivo elegido por el usuario. */
  async uploadImage(category: Category, file: File): Promise<boolean> {

    try {

      const path = await this.library.saveCover(
        `cat-${category.kind}-${category.slug}`,
        file
      );

      this.putImage(category, path, 'upload');

      return true;

    } catch (error) {

      this.notifications.error(
        'No se pudo guardar la imagen',
        this.messageOf(error)
      );

      return false;
    }
  }

  /** Imagen desde una dirección web. */
  async imageFromUrl(
    category: Category,
    url: string,
    silent = false
  ): Promise<boolean> {

    try {

      const path = await invoke<string>(
        'download_category_image',
        {
          kind: category.kind,
          name: category.name,
          url: url.trim(),
          slug: category.slug
        }
      );

      this.putImage(category, path, 'url');

      return true;

    } catch (error) {

      if (!silent) {

        this.notifications.error(
          'No se pudo usar esa dirección',
          this.messageOf(error)
        );
      }

      return false;
    }
  }

  /** Busca una imagen automáticamente (Deezer, y iTunes para álbumes). */
  async findImage(category: Category): Promise<boolean> {

    try {

      const path = await invoke<string | null>(
        'find_category_image',
        {
          kind: category.kind,
          name: category.name,
          artist: category.artist ?? null,
          slug: category.slug
        }
      );

      if (!path) {
        this.rememberMiss(category.id);
        return false;
      }

      this.putImage(category, path, 'auto');

      return true;

    } catch (error) {

      this.notifications.error(
        'No se pudo buscar la imagen',
        this.messageOf(error)
      );

      return false;
    }
  }

  /** Busca imágenes para las categorías que aún no tienen. */
  async findMissingImages(kind: CategoryKind): Promise<void> {

    if (this.imageJob().running) {
      return;
    }

    const misses = this.readJson<Record<string, number>>(MISSES_KEY, {});
    const now = Date.now();

    const pending = (kind === 'artist' ? this.artists() : this.albums())
      .filter(category =>
        !this.storedImages()[category.id] &&
        now - (misses[category.id] ?? 0) > MISS_TTL
      );

    if (pending.length === 0) {

      this.notifications.info(
        'Nada que buscar',
        'Todas las categorías tienen imagen o ya se buscaron hace poco.'
      );

      return;
    }

    this.imageJobCancelled = false;

    this.imageJob.set({
      running: true,
      done: 0,
      total: pending.length,
      found: 0
    });

    for (const category of pending) {

      if (this.imageJobCancelled) {
        break;
      }

      const found = await this.findImage(category);

      this.imageJob.update(job => ({
        ...job,
        done: job.done + 1,
        found: job.found + (found ? 1 : 0)
      }));

      await new Promise(resolve => setTimeout(resolve, IMAGE_SEARCH_GAP));
    }

    const result = this.imageJob();

    this.imageJob.update(job => ({ ...job, running: false }));

    this.notifications.success(
      'Búsqueda de imágenes terminada',
      `Se encontraron ${result.found} de ${result.done}.`
    );
  }

  cancelImageSearch(): void {
    this.imageJobCancelled = true;
  }

  private putImage(
    category: Category,
    path: string,
    source: CategoryImage['source']
  ): void {

    this.storedImages.update(images => ({
      ...images,
      [category.id]: {
        path,
        source,
        updatedAt: Date.now()
      }
    }));

    this.writeJson(IMAGES_KEY, this.storedImages());
  }

  private rememberMiss(id: string): void {

    const misses = this.readJson<Record<string, number>>(MISSES_KEY, {});

    misses[id] = Date.now();

    this.writeJson(MISSES_KEY, misses);
  }

  // ===========================================================
  // DETECCIÓN CON SENSE
  // ===========================================================

  readonly detecting = signal(false);

  readonly detectProgress = signal({ done: 0, total: 0 });

  readonly proposals = signal<CategoryProposal[]>([]);

  private detectCancelled = false;

  /** ¿Los datos de la canción parecen incompletos o sucios? */
  needsDetection(track: Track): boolean {

    return (
      isUnknown(track.artist) ||
      isUnknown(track.album) ||
      /\b(vevo|topic|official)\b/i.test(track.artist ?? '')
    );
  }

  readonly pendingDetectionCount = computed(
    () => this.library.tracks().filter(
      track => track.origin !== 'remote' && this.needsDetection(track)
    ).length
  );

  async detect(scope: 'pending' | 'all' | Track[]): Promise<void> {

    if (this.detecting()) {
      return;
    }

    const tracks = Array.isArray(scope)
      ? scope.filter(track => track.origin !== 'remote')
      : this.library.tracks().filter(
        track =>
          track.origin !== 'remote' &&
          (scope === 'all' || this.needsDetection(track))
      );

    if (tracks.length === 0) {

      this.notifications.info(
        'Nada que analizar',
        'Sense no detectó ninguna sugerencia.'
      );

      return;
    }

    this.detecting.set(true);
    this.detectCancelled = false;
    this.proposals.set([]);
    this.detectProgress.set({ done: 0, total: tracks.length });

    try {

      for (let start = 0; start < tracks.length; start += DETECT_BATCH_SIZE) {

        if (this.detectCancelled) {
          break;
        }

        const batch = tracks.slice(start, start + DETECT_BATCH_SIZE);

        const detected = await invoke<DetectedTrack[]>(
          'detect_library_categories',
          {
            tracks: batch.map(track => ({
              id: track.id,
              title: track.title,
              artist: track.artist,
              album: track.album,
              genre: track.genre ?? null,
              fileName: fileName(track.path)
            }))
          }
        );

        this.proposals.update(list => [
          ...list,
          ...this.toProposals(batch, detected)
        ]);

        this.detectProgress.update(progress => ({
          ...progress,
          done: Math.min(progress.total, start + batch.length)
        }));
      }

      if (this.proposals().length === 0 && !this.detectCancelled) {

        this.notifications.info(
          'Sense no encontró cambios',
          'Los datos de las canciones analizadas ya parecen correctos.'
        );
      }

    } catch (error) {

      this.notifications.error(
        'No se pudo analizar la biblioteca',
        this.messageOf(error)
      );

    } finally {

      this.detecting.set(false);
    }
  }

  cancelDetection(): void {
    this.detectCancelled = true;
  }

  toggleProposal(trackId: string): void {

    this.proposals.update(list =>
      list.map(item =>
        item.trackId === trackId
          ? { ...item, selected: !item.selected }
          : item
      )
    );
  }

  setAllProposals(selected: boolean): void {

    this.proposals.update(list =>
      list.map(item => ({ ...item, selected }))
    );
  }

  discardProposals(): void {
    this.proposals.set([]);
  }

  /**
   * Aplica las propuestas marcadas a la biblioteca.
   *
   * Usa los metadatos editables de la biblioteca, así que cada
   * cambio se puede deshacer desde la edición de metadatos.
   */
  applyProposals(includeTitles: boolean): number {

    let applied = 0;

    for (const proposal of this.proposals()) {

      if (!proposal.selected) {
        continue;
      }

      const track = this.library.getTrack(proposal.trackId);

      if (!track) {
        continue;
      }

      this.library.updateMetadata(
        proposal.trackId,
        {
          title: includeTitles ? proposal.next.title : proposal.current.title,
          artist: proposal.next.artist,
          album: proposal.next.album,
          genre: track.genre
        }
      );

      applied++;
    }

    this.proposals.update(list => list.filter(item => !item.selected));

    if (applied > 0) {

      this.notifications.success(
        'Biblioteca actualizada',
        applied === 1
          ? 'Se aplicó un cambio.'
          : `Se aplicaron ${applied} cambios.`
      );
    }

    return applied;
  }

  private toProposals(
    batch: Track[],
    detected: DetectedTrack[]
  ): CategoryProposal[] {

    const byId = new Map(batch.map(track => [track.id, track]));
    const proposals: CategoryProposal[] = [];

    for (const item of detected) {

      const track = byId.get(item.id);

      if (!track) {
        continue;
      }

      const current = {
        title: track.title ?? '',
        artist: track.artist ?? '',
        album: track.album ?? ''
      };

      const next = {
        title: item.title ?? current.title,
        artist: item.artist ?? current.artist,
        album: item.album ?? current.album
      };

      const unchanged =
        next.title.trim() === current.title.trim() &&
        next.artist.trim() === current.artist.trim() &&
        next.album.trim() === current.album.trim();

      if (unchanged) {
        continue;
      }

      proposals.push({
        trackId: track.id,
        current,
        next,
        confidence: item.confidence,
        selected: item.confidence >= AUTO_SELECT_CONFIDENCE
      });
    }

    return proposals;
  }

  // ===========================================================
  // INTERNOS
  // ===========================================================

  private messageOf(error: unknown): string {

    if (typeof error === 'string') {
      return error;
    }

    if (error instanceof Error) {
      return error.message;
    }

    return 'Error desconocido.';
  }

  private readJson<T>(key: string, fallback: T): T {

    try {

      const raw = localStorage.getItem(key);

      return raw ? JSON.parse(raw) as T : fallback;

    } catch {

      return fallback;
    }
  }

  private writeJson(key: string, value: unknown): void {

    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (error) {

      console.error(
        'No se pudo guardar en el almacenamiento local:',
        error
      );
    }
  }
}

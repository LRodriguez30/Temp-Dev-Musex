import {
  Component,
  ElementRef,
  HostListener,
  ViewChild,
  computed,
  inject,
  signal
} from '@angular/core';
import { Router } from '@angular/router';

import { LibraryService } from '../../core/services/library.service';
import { PlayerService } from '../../core/services/player.service';
import { ModalService } from '../../core/services/modal.service';
import { PlaylistService } from '../../core/services/playlist.service';
import {
  CategoriesService,
  normalizeText
} from '../../core/services/categories.service';
import { Track } from '../../core/models/track.model';
import { Playlist } from '../../core/models/playlist.model';
import { Category } from '../../core/models/category.model';

/** Qué tipo de resultado es. */
export type SearchResultType =
  | 'track'
  | 'playlist'
  | 'artist'
  | 'album';

export type SearchFilter = 'all' | SearchResultType;

interface SearchResult {
  /** Único entre tipos: `${type}:${id}`. */
  id: string;
  title: string;
  subtitle: string;
  type: SearchResultType;
  thumb?: string;
  track?: Track;
  playlist?: Playlist;
  category?: Category;
}

/** Máximo de resultados por tipo al filtrar. */
const MAX_PER_TYPE = 60;

/** Máximo por grupo en la vista "Todo" (salvo canciones). */
const MAX_PER_GROUP = 4;

/**
 * Búsqueda global de Musex.
 *
 * Busca en canciones, playlists, artistas y álbumes (las dos últimas
 * son las categorías de la biblioteca). Enter reproduce una canción
 * o abre la playlist o categoría seleccionada.
 */
@Component({
  selector: 'app-search-modal',
  standalone: true,
  imports: [],
  templateUrl: './search-modal.component.html',
  styleUrl: './search-modal.component.css'
})
export class SearchModalComponent {

  @ViewChild('searchInput')
  private searchInput?: ElementRef<HTMLInputElement>;

  @ViewChild('searchResultsList')
  private searchResultsList?: ElementRef<HTMLDivElement>;

  private readonly libraryService = inject(LibraryService);
  private readonly playerService = inject(PlayerService);
  private readonly modalService = inject(ModalService);
  private readonly playlistService = inject(PlaylistService);
  private readonly categories = inject(CategoriesService);
  private readonly router = inject(Router);

  readonly chips: { value: SearchFilter; label: string }[] = [
    { value: 'all', label: 'Todo' },
    { value: 'track', label: 'Canciones' },
    { value: 'playlist', label: 'Playlists' },
    { value: 'artist', label: 'Artistas' },
    { value: 'album', label: 'Álbumes' }
  ];

  readonly searchQuery = signal('');
  readonly filter = signal<SearchFilter>('all');
  readonly selectedSearchIndex = signal(-1);

  readonly hasQuery = computed(
    () => this.searchQuery().trim().length > 0
  );

  // ===========================================================
  // COINCIDENCIAS
  // ===========================================================

  private readonly matches = computed(() => {

    const empty: Record<SearchResultType, SearchResult[]> = {
      track: [],
      playlist: [],
      artist: [],
      album: []
    };

    const query = this.searchQuery().trim();

    if (!query) {
      return empty;
    }

    const wanted = normalizeText(query);

    // ----- Canciones (misma búsqueda de siempre) -----

    empty.track = this.libraryService
      .searchTracks(query)
      .map(track => ({
        id: `track:${track.id}`,
        title: track.title,
        subtitle: `${track.artist} · ${track.album}`,
        type: 'track' as const,
        thumb: this.usableImage(track.image),
        track
      }));

    // ----- Playlists -----

    empty.playlist = this.rank(
      this.playlistService.allPlaylists()
        .filter(playlist => normalizeText(playlist.name).includes(wanted)),
      playlist => playlist.name,
      wanted
    ).map(playlist => ({
      id: `playlist:${playlist.id}`,
      title: playlist.name,
      subtitle: playlist.count === 1
        ? 'Playlist · 1 canción'
        : `Playlist · ${playlist.count} canciones`,
      type: 'playlist' as const,
      playlist
    }));

    // ----- Artistas -----

    empty.artist = this.rank(
      this.categories.artists()
        .filter(category => normalizeText(category.name).includes(wanted)),
      category => category.name,
      wanted
    ).map(category => this.fromCategory(category));

    // ----- Álbumes (también por artista) -----

    empty.album = this.rank(
      this.categories.albums().filter(category =>
        normalizeText(category.name).includes(wanted) ||
        normalizeText(category.artist ?? '').includes(wanted)
      ),
      category => category.name,
      wanted
    ).map(category => this.fromCategory(category));

    return empty;
  });

  /** Cantidad de coincidencias por tipo (para las pastillas). */
  readonly counts = computed<Record<SearchFilter, number>>(() => {

    const found = this.matches();

    return {
      all:
        found.track.length +
        found.playlist.length +
        found.artist.length +
        found.album.length,
      track: found.track.length,
      playlist: found.playlist.length,
      artist: found.artist.length,
      album: found.album.length
    };
  });

  readonly filteredSearchResults = computed<SearchResult[]>(() => {

    const found = this.matches();
    const filter = this.filter();

    if (filter !== 'all') {
      return found[filter].slice(0, MAX_PER_TYPE);
    }

    return [
      ...found.playlist.slice(0, MAX_PER_GROUP),
      ...found.artist.slice(0, MAX_PER_GROUP),
      ...found.album.slice(0, MAX_PER_GROUP),
      ...found.track.slice(0, MAX_PER_TYPE)
    ];
  });

  // ===========================================================
  // CICLO DE VIDA
  // ===========================================================

  ngAfterViewInit(): void {

    setTimeout(() => {
      this.searchInput?.nativeElement.focus();
    });
  }

  // ===========================================================
  // ENTRADA
  // ===========================================================

  updateSearch(query: string): void {

    this.searchQuery.set(query);

    this.resetSelection();

    setTimeout(() => {
      this.searchResultsList
        ?.nativeElement
        .scrollTo({ top: 0, behavior: 'smooth' });
    });
  }

  setFilter(filter: SearchFilter): void {

    this.filter.set(filter);

    this.resetSelection();

    this.searchInput?.nativeElement.focus();
  }

  private resetSelection(): void {

    this.selectedSearchIndex.set(
      this.filteredSearchResults().length > 0 ? 0 : -1
    );
  }

  handleSearchKeydown(event: KeyboardEvent): void {

    const results = this.filteredSearchResults();

    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {

      event.preventDefault();

      if (results.length === 0) {
        return;
      }

      const current = this.selectedSearchIndex();

      const next = event.key === 'ArrowDown'
        ? (current < results.length - 1 ? current + 1 : 0)
        : (current > 0 ? current - 1 : results.length - 1);

      this.selectedSearchIndex.set(next);

      setTimeout(() => this.scrollToSelectedResult());

      return;
    }

    if (event.key === 'Enter') {
      event.preventDefault();
      this.confirmSearch();
      return;
    }

    if (event.key === 'Escape') {
      event.preventDefault();
      this.close();
    }
  }

  selectSearchResult(index: number): void {
    this.selectedSearchIndex.set(index);
  }

  private scrollToSelectedResult(): void {

    const index = this.selectedSearchIndex();

    if (index < 0) {
      return;
    }

    document
      .getElementById(`search-result-${index}`)
      ?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  // ===========================================================
  // CONFIRMAR
  // ===========================================================

  confirmSearch(): void {

    const index = this.selectedSearchIndex();
    const results = this.filteredSearchResults();

    if (index < 0 || index >= results.length) {
      return;
    }

    const result = results[index];

    switch (result.type) {

      case 'track':

        if (result.track) {
          void this.playerService.playTrack(result.track.id);
        }

        break;

      case 'playlist':

        if (result.playlist) {
          void this.router.navigate(['/playlist', result.playlist.id]);
        }

        break;

      case 'artist':
      case 'album':

        if (result.category) {
          void this.router.navigate([
            '/categories',
            result.category.kind,
            result.category.slug
          ]);
        }

        break;
    }

    this.close();
  }

  clearRecentSearches(): void {

    this.searchQuery.set('');
    this.selectedSearchIndex.set(-1);
  }

  close(): void {
    this.modalService.close();
  }

  // ===========================================================
  // PRESENTACIÓN
  // ===========================================================

  groupLabel(type: SearchResultType): string {

    switch (type) {
      case 'track': return 'Canciones';
      case 'playlist': return 'Playlists';
      case 'artist': return 'Artistas';
      case 'album': return 'Álbumes';
    }
  }

  // ===========================================================
  // INTERNOS
  // ===========================================================

  private fromCategory(category: Category): SearchResult {

    const image = this.categories.imageUrl(category) ?? category.covers[0];

    return {
      id: `${category.kind}:${category.slug}`,
      title: category.name,
      subtitle: category.kind === 'artist'
        ? `Artista · ${this.songs(category.count)}`
        : `Álbum · ${category.artist ? category.artist + ' · ' : ''}${this.songs(category.count)}`,
      type: category.kind,
      thumb: image,
      category
    };
  }

  private songs(count: number): string {
    return count === 1 ? '1 canción' : `${count} canciones`;
  }

  /** Primero los nombres que empiezan por lo escrito. */
  private rank<T>(
    items: T[],
    name: (item: T) => string,
    wanted: string
  ): T[] {

    return [...items].sort((a, b) => {

      const first = normalizeText(name(a)).startsWith(wanted) ? 0 : 1;
      const second = normalizeText(name(b)).startsWith(wanted) ? 0 : 1;

      return first - second;
    });
  }

  private usableImage(image: string | undefined): string | undefined {

    return image && !image.includes('default-cover')
      ? image
      : undefined;
  }

  @HostListener('document:keydown', ['$event'])
  handleGlobalKeyboard(_event: KeyboardEvent): void {
    // Reservado para atajos globales del modal.
  }
}

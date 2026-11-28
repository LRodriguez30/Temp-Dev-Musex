import { Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';

import { Category } from '../../core/models/category.model';
import { Track } from '../../core/models/track.model';
import { CategoriesService } from '../../core/services/categories.service';
import { DownloadService } from '../../core/services/download.service';
import { ExploreStoreService } from '../../core/services/explore-store.service';
import { HistoryService } from '../../core/services/history.service';
import { LibraryService } from '../../core/services/library.service';
import { PitchService } from '../../core/services/pitch.service';
import { PlayerService } from '../../core/services/player.service';
import { PlaylistService } from '../../core/services/playlist.service';
import { SenseService } from '../../core/services/sense.service';
import { IS_ANDROID } from '../../core/platform/invoke';

interface Tile {
  label: string;
  value: string;
  hint: string;
  route: string;
  icon: string;
}

/** Cuántos elementos muestran las listas del resumen. */
const RECENT_COUNT = 6;
const ARTIST_COUNT = 6;

/**
 * Resumen de Musex para la pantalla de inicio.
 *
 * Reúne en un vistazo lo que hay en cada sección (biblioteca,
 * favoritos, playlists, categorías, descargas, historial, Explorar,
 * Archivero, Sense…) con un acceso directo a cada una.
 */
@Component({
  selector: 'app-home-overview',
  standalone: true,
  imports: [RouterLink],
  templateUrl: './home-overview.component.html',
  styleUrl: './home-overview.component.css'
})
export class HomeOverviewComponent {

  private readonly library = inject(LibraryService);
  private readonly playlists = inject(PlaylistService);
  private readonly downloads = inject(DownloadService);
  private readonly history = inject(HistoryService);
  private readonly explore = inject(ExploreStoreService);
  private readonly sense = inject(SenseService);
  private readonly pitch = inject(PitchService);
  private readonly player = inject(PlayerService);

  readonly categories = inject(CategoriesService);

  // ===========================================================
  // DATOS
  // ===========================================================

  private readonly totalSeconds = computed(
    () => this.library.tracks().reduce(
      (total, track) => total + (track.duration || 0),
      0
    )
  );

  private readonly favoriteCount = computed(
    () => this.library.tracks().filter(track => track.favorite).length
  );

  readonly activeDownloads = computed(
    () => this.downloads.queue().filter(
      download => download.status === 'downloading'
    )
  );

  private readonly waitingDownloads = computed(
    () => this.downloads.queue().filter(
      download => download.status === 'pending'
    ).length
  );

  readonly recentDownloads = computed(
    () => this.downloads.completed().slice(0, 3)
  );

  /** Últimas canciones agregadas a la biblioteca. */
  readonly recentTracks = computed<Track[]>(() =>
    [...this.library.tracks()]
      .sort((a, b) => this.time(b.addedAt) - this.time(a.addedAt))
      .slice(0, RECENT_COUNT)
  );

  /** Artistas con más canciones. */
  readonly topArtists = computed<Category[]>(() =>
    [...this.categories.artists()]
      .sort((a, b) => b.count - a.count)
      .slice(0, ARTIST_COUNT)
  );

  readonly tiles = computed<Tile[]>(() => {

    const tracks = this.library.tracks().length;
    const artists = this.categories.artists().length;
    const albums = this.categories.albums().length;
    const active = this.activeDownloads().length;
    const waiting = this.waitingDownloads();
    const done = this.downloads.completed().length;
    const settings = this.sense.settings();

    const semitones = this.pitch.semitones();

    const tiles: Tile[] = [
      {
        label: 'Biblioteca',
        value: this.plural(tracks, 'canción', 'canciones'),
        hint: tracks > 0 ? this.formatTotal(this.totalSeconds()) : 'Aún vacía',
        route: '/library',
        icon: 'M9 18V5l12-2v13|c6,18,3|c18,16,3'
      },
      {
        label: 'Favoritos',
        value: String(this.favoriteCount()),
        hint: this.favoriteCount() === 1 ? 'canción favorita' : 'canciones favoritas',
        route: '/favorites',
        icon: 'M12 21s-7-4.4-9.5-9A5.5 5.5 0 0 1 12 6a5.5 5.5 0 0 1 9.5 6c-2.5 4.6-9.5 9-9.5 9Z'
      },
      {
        label: 'Playlists',
        value: String(this.playlists.allPlaylists().length),
        hint: 'listas creadas',
        route: '/playlists',
        icon: 'M8 6h13|M8 12h13|M8 18h13|M3 6h.01|M3 12h.01|M3 18h.01'
      },
      {
        label: 'Categorías',
        value: `${artists} · ${albums}`,
        hint: 'artistas · álbumes',
        route: '/categories',
        icon: 'r3,3|r14,3|r14,14|r3,14'
      },
      {
        label: 'Descargas',
        value: active > 0 ? `${active} en curso` : String(done),
        hint: waiting > 0
          ? `${waiting} en espera`
          : (active > 0 ? `${done} completadas` : 'completadas'),
        route: '/downloads',
        icon: 'M12 3v12|m7 10 5 5 5-5|M5 21h14'
      },
      {
        label: 'Historial',
        value: String(this.history.entries().length),
        hint: 'reproducciones',
        route: '/history',
        icon: 'M3 12a9 9 0 1 0 3-6.7L3 8|M3 3v5h5|M12 7v5l3 2'
      },
      {
        label: 'Explorar',
        value: String(this.explore.items().length),
        hint: 'descubrimientos guardados',
        route: '/explore',
        icon: 'c12,12,9|m16 8-2 6-6 2 2-6Z'
      },
      {
        label: 'Ecualizador',
        value: 'Sonido',
        hint: 'ajusta tus presets',
        route: '/equalizer',
        icon: 'M4 21v-7|M4 10V3|M12 21v-9|M12 8V3|M20 21v-5|M20 12V3|M1 14h6|M9 8h6|M17 16h6'
      },
      {
        label: 'Sense',
        value: settings.enabled ? 'Activo' : 'Inactivo',
        hint: semitones !== 0
          ? `Tono ${semitones > 0 ? '+' : '\u2212'}${Math.abs(semitones)}`
          : (settings.hasApiKey ? 'IA lista' : 'Sin API Key'),
        route: '/sense',
        icon: 'M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9Z'
      },
      {
        label: 'Estadísticas',
        value: 'Tu actividad',
        hint: 'qué escuchas más',
        route: '/stats',
        icon: 'M3 3v18h18|M7 14v4|M12 8v10|M17 11v7'
      }
    ];

    // El Archivero gestiona carpetas del escritorio.
    if (!IS_ANDROID) {

      tiles.splice(7, 0, {
        label: 'Archivero',
        value: 'Carpetas',
        hint: 'organiza tu música',
        route: '/archivero',
        icon: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z'
      });
    }

    return tiles;
  });

  // ===========================================================
  // ACCIONES
  // ===========================================================

  play(track: Track): void {
    void this.player.playTrack(track.id);
  }

  // ===========================================================
  // PRESENTACIÓN
  // ===========================================================

  /** Divide el texto del icono en trazos SVG sencillos. */
  paths(icon: string): { kind: 'path' | 'circle' | 'rect'; value: string }[] {

    return icon.split('|').map(part => {

      if (part.startsWith('c')) {
        return { kind: 'circle' as const, value: part.slice(1) };
      }

      if (part.startsWith('r') && /^r\d/.test(part)) {
        return { kind: 'rect' as const, value: part.slice(1) };
      }

      return { kind: 'path' as const, value: part };
    });
  }

  circle(value: string): { x: string; y: string; r: string } {

    const [x, y, r] = value.split(',');

    return { x, y, r };
  }

  rect(value: string): { x: string; y: string } {

    const [x, y] = value.split(',');

    return { x, y };
  }

  initial(name: string): string {
    return name.trim().charAt(0).toUpperCase() || '?';
  }

  progress(value: number): number {
    return Math.max(0, Math.min(100, Math.round(value)));
  }

  addedLabel(track: Track): string {

    const time = this.time(track.addedAt);

    if (!time) {
      return '';
    }

    const days = Math.floor((Date.now() - time) / 86_400_000);

    if (days <= 0) {
      return 'Hoy';
    }

    if (days === 1) {
      return 'Ayer';
    }

    return days < 30 ? `Hace ${days} días` : `Hace ${Math.floor(days / 30)} mes${days >= 60 ? 'es' : ''}`;
  }

  private time(value: string | undefined): number {

    const parsed = value ? Date.parse(value) : NaN;

    return Number.isFinite(parsed) ? parsed : 0;
  }

  private plural(count: number, one: string, many: string): string {
    return `${count} ${count === 1 ? one : many}`;
  }

  private formatTotal(seconds: number): string {

    const minutes = Math.round(seconds / 60);

    if (minutes < 60) {
      return `${minutes} min en total`;
    }

    const hours = Math.floor(minutes / 60);

    return `${hours} h ${String(minutes % 60).padStart(2, '0')} min en total`;
  }
}

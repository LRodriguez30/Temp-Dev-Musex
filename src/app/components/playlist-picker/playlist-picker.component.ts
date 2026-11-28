import {
  Component,
  HostListener,
  computed,
  input,
  output,
  signal
} from '@angular/core';

export interface PickerEntry {
  id: string;
  title: string;
  /** Segundos. */
  duration?: number;
}

export interface PickerData {
  title: string;
  entries: PickerEntry[];
  /** La lista tenía más videos de los que se muestran. */
  truncated: boolean;
}

/**
 * Selector de canciones de una lista de reproducción.
 *
 * Se abre antes de empezar a descargar: todo viene marcado y el
 * usuario desmarca lo que no quiere (con filtro, "Todas", "Ninguna",
 * "Invertir" y selección por rango con Mays) y confirma.
 */
@Component({
  selector: 'app-playlist-picker',
  standalone: true,
  templateUrl: './playlist-picker.component.html',
  styleUrl: './playlist-picker.component.css'
})
export class PlaylistPickerComponent {

  readonly data = input.required<PickerData>();

  /** IDs elegidos, en el orden de la lista. */
  readonly confirmed = output<string[]>();

  readonly cancelled = output<void>();

  private readonly chosen = signal<ReadonlySet<string> | null>(null);

  readonly query = signal('');

  private lastClicked = -1;

  /** Selección actual (al abrir, todas). */
  readonly selection = computed<ReadonlySet<string>>(
    () => this.chosen() ?? new Set(this.data().entries.map(entry => entry.id))
  );

  readonly visible = computed(() => {

    const text = this.query().trim().toLowerCase();

    const entries = this.data().entries;

    return text
      ? entries.filter(entry => entry.title.toLowerCase().includes(text))
      : entries;
  });

  readonly count = computed(() => this.selection().size);

  readonly totalSeconds = computed(() =>
    this.data().entries
      .filter(entry => this.selection().has(entry.id))
      .reduce((total, entry) => total + (entry.duration ?? 0), 0)
  );

  readonly allVisibleSelected = computed(() => {

    const visible = this.visible();

    return visible.length > 0 &&
      visible.every(entry => this.selection().has(entry.id));
  });

  // ===========================================================
  // SELECCIÓN
  // ===========================================================

  toggle(entry: PickerEntry, index: number, event: MouseEvent): void {

    const next = new Set(this.selection());

    // Con Mays se marca o desmarca todo el rango desde el último clic.
    if (event.shiftKey && this.lastClicked >= 0) {

      const visible = this.visible();
      const from = Math.min(this.lastClicked, index);
      const to = Math.max(this.lastClicked, index);
      const mark = !next.has(entry.id);

      for (const item of visible.slice(from, to + 1)) {

        if (mark) {
          next.add(item.id);
        } else {
          next.delete(item.id);
        }
      }

    } else if (next.has(entry.id)) {

      next.delete(entry.id);

    } else {

      next.add(entry.id);
    }

    this.lastClicked = index;
    this.chosen.set(next);
  }

  selectVisible(): void {

    const next = new Set(this.selection());

    for (const entry of this.visible()) {
      next.add(entry.id);
    }

    this.chosen.set(next);
  }

  clearVisible(): void {

    const next = new Set(this.selection());

    for (const entry of this.visible()) {
      next.delete(entry.id);
    }

    this.chosen.set(next);
  }

  invertVisible(): void {

    const next = new Set(this.selection());

    for (const entry of this.visible()) {

      if (next.has(entry.id)) {
        next.delete(entry.id);
      } else {
        next.add(entry.id);
      }
    }

    this.chosen.set(next);
  }

  setQuery(event: Event): void {

    this.query.set((event.target as HTMLInputElement).value);

    this.lastClicked = -1;
  }

  // ===========================================================
  // ACCIONES
  // ===========================================================

  confirm(): void {

    if (this.count() === 0) {
      return;
    }

    const selected = this.selection();

    this.confirmed.emit(
      this.data().entries
        .filter(entry => selected.has(entry.id))
        .map(entry => entry.id)
    );
  }

  cancel(): void {
    this.cancelled.emit();
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    this.cancel();
  }

  // ===========================================================
  // FORMATO
  // ===========================================================

  formatTime(seconds: number | undefined): string {

    if (!seconds || seconds <= 0) {
      return '';
    }

    const total = Math.round(seconds);
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const rest = String(total % 60).padStart(2, '0');

    return hours > 0
      ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}`
      : `${minutes}:${rest}`;
  }

  formatTotal(seconds: number): string {

    const minutes = Math.round(seconds / 60);

    if (minutes < 60) {
      return `${minutes} min`;
    }

    return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')} min`;
  }
}

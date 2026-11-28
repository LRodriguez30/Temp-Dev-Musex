import {
  Component,
  ElementRef,
  computed,
  effect,
  inject,
  signal,
  untracked,
  viewChild
} from '@angular/core';

import { LibraryService } from '../../core/services/library.service';
import {
  LyricLine,
  LyricsService,
  TrackLyrics
} from '../../core/services/lyrics.service';
import { PlayerService } from '../../core/services/player.service';

/** Tras tocar la rueda o la pantalla, el seguimiento automático se pausa. */
const MANUAL_SCROLL_PAUSE = 4000;

/** Tamaños de letra disponibles (px) y clave de almacenamiento. */
const FONT_SIZES = [13, 15, 17, 20];
const FONT_KEY = 'musex.lyrics.fontStep';
const DEFAULT_FONT_STEP = 1;

/** Marca de tiempo al inicio de una línea: [01:23.45] */
const LEADING_STAMPS = /^\s*(?:\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]\s*)+/;

/**
 * Panel de letras de la canción en reproducción.
 *
 * - Lectura: letra sincronizada que sigue a la canción (clic en una
 *   línea para saltar ahí) o texto plano, con tamaño ajustable.
 * - Edición: editor con marcado de tiempos desde el reproductor,
 *   detección del formato, pegar, quitar tiempos y atajos.
 */
@Component({
  selector: 'app-lyrics',
  standalone: true,
  templateUrl: './lyrics.component.html',
  styleUrl: './lyrics.component.css'
})
export class LyricsComponent {

  readonly lyricsService = inject(LyricsService);

  private readonly player = inject(PlayerService);
  private readonly library = inject(LibraryService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  private readonly editor =
    viewChild<ElementRef<HTMLTextAreaElement>>('editor');

  readonly status = this.lyricsService.status;
  readonly lyrics = this.lyricsService.lyrics;

  // ===========================================================
  // ESTADO
  // ===========================================================

  readonly editing = signal(false);

  /** Texto que se está editando. */
  readonly draft = signal('');

  /** Texto con el que se abrió el editor (para saber si hay cambios). */
  private readonly original = signal('');

  /** Tras un primer "Cancelar" con cambios, pide confirmar. */
  readonly confirmDiscard = signal(false);

  readonly fontStep = signal(this.readFontStep());

  readonly fontSize = computed(() => FONT_SIZES[this.fontStep()]);

  readonly canGrow = computed(() => this.fontStep() < FONT_SIZES.length - 1);
  readonly canShrink = computed(() => this.fontStep() > 0);

  private manualScrollUntil = 0;

  private readonly currentId = computed(
    () => this.player.state().currentTrackId
  );

  readonly track = computed(() => {

    const id = this.currentId();

    return id ? this.library.getTrack(id) : undefined;
  });

  // ===========================================================
  // LÍNEA ACTIVA
  // ===========================================================

  readonly activeIndex = computed(() => {

    const lines = this.lyrics()?.synced;

    if (!lines) {
      return -1;
    }

    // Adelanta un poco para que la línea cambie justo al cantarse.
    const time = this.player.state().currentTime + 0.25;

    let low = 0;
    let high = lines.length - 1;
    let found = -1;

    while (low <= high) {

      const mid = (low + high) >> 1;

      if (lines[mid].time <= time) {
        found = mid;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }

    return found;
  });

  // ===========================================================
  // ESTADO DEL EDITOR
  // ===========================================================

  readonly dirty = computed(() => this.draft() !== this.original());

  private readonly draftLines = computed(
    () => this.draft().split('\n')
  );

  /** Líneas con marca de tiempo. */
  readonly stampedCount = computed(
    () => this.draftLines().filter(line => LEADING_STAMPS.test(line)).length
  );

  /** Con al menos dos tiempos se guarda como letra sincronizada. */
  readonly isSynced = computed(() => this.stampedCount() >= 2);

  readonly lineCount = computed(
    () => this.draftLines().filter(line => line.trim()).length
  );

  readonly nowLabel = computed(
    () => this.formatStamp(this.player.state().currentTime)
  );

  readonly playing = computed(() => this.player.state().playing);

  // ===========================================================
  // EFECTOS
  // ===========================================================

  constructor() {

    // Al cambiar de canción: cierra el editor y carga su letra.
    effect(() => {

      const id = this.currentId();

      untracked(() => {

        this.editing.set(false);
        this.confirmDiscard.set(false);

        const track = id ? this.library.getTrack(id) : undefined;

        if (track) {
          void this.lyricsService.load(track);
        } else {
          this.lyricsService.reset();
        }
      });
    });

    // Mantiene visible la línea activa.
    effect(() => {

      const index = this.activeIndex();

      if (index < 0 || Date.now() < this.manualScrollUntil) {
        return;
      }

      setTimeout(() => {

        this.host.nativeElement
          .querySelector('.lyric-line.is-active')
          ?.scrollIntoView({
            block: 'center',
            behavior: 'smooth'
          });

      }, 0);
    });
  }

  // ===========================================================
  // LECTURA
  // ===========================================================

  onManualScroll(): void {
    this.manualScrollUntil = Date.now() + MANUAL_SCROLL_PAUSE;
  }

  seekTo(line: LyricLine): void {

    this.manualScrollUntil = 0;

    void this.player.seek(line.time);
  }

  retry(): void {

    const track = this.track();

    if (track) {
      void this.lyricsService.load(track, true);
    }
  }

  discardStored(): void {

    const track = this.track();

    if (track) {
      this.editing.set(false);
      void this.lyricsService.removeStored(track);
    }
  }

  sourceLabel(data: TrackLyrics): string {

    if (data.source === 'manual') {
      return data.synced ? 'Tuya · sincronizada' : 'Tuya · sin sincronizar';
    }

    return data.synced
      ? 'Sincronizada · LRCLIB'
      : 'Sin sincronizar · LRCLIB';
  }

  grow(): void {
    this.setFontStep(this.fontStep() + 1);
  }

  shrink(): void {
    this.setFontStep(this.fontStep() - 1);
  }

  private setFontStep(step: number): void {

    const next = Math.min(FONT_SIZES.length - 1, Math.max(0, step));

    this.fontStep.set(next);

    try {
      localStorage.setItem(FONT_KEY, String(next));
    } catch {
      // Sin almacenamiento: el tamaño solo dura la sesión.
    }
  }

  private readFontStep(): number {

    try {

      const value = Number(localStorage.getItem(FONT_KEY));

      return Number.isInteger(value) && value >= 0 && value < FONT_SIZES.length
        ? value
        : DEFAULT_FONT_STEP;

    } catch {

      return DEFAULT_FONT_STEP;
    }
  }

  // ===========================================================
  // EDICIÓN
  // ===========================================================

  startEdit(): void {

    const text = this.lyricsService.editableText();

    this.draft.set(text);
    this.original.set(text);
    this.confirmDiscard.set(false);
    this.editing.set(true);

    setTimeout(() => this.editor()?.nativeElement.focus());
  }

  /** Con cambios sin guardar pide una segunda confirmación. */
  cancelEdit(): void {

    if (this.dirty() && !this.confirmDiscard()) {
      this.confirmDiscard.set(true);
      return;
    }

    this.confirmDiscard.set(false);
    this.editing.set(false);
  }

  keepEditing(): void {
    this.confirmDiscard.set(false);
    this.editor()?.nativeElement.focus();
  }

  onDraft(event: Event): void {

    this.draft.set((event.target as HTMLTextAreaElement).value);

    this.confirmDiscard.set(false);
  }

  saveEdit(): void {

    const track = this.track();

    if (!track || !this.draft().trim()) {
      return;
    }

    if (this.lyricsService.saveManual(track, this.draft())) {
      this.confirmDiscard.set(false);
      this.editing.set(false);
    }
  }

  /**
   * Pone (o reemplaza) la marca de tiempo de la línea donde está el
   * cursor con el instante actual de la canción y pasa a la siguiente.
   */
  markLine(): void {

    const element = this.editor()?.nativeElement;

    if (!element) {
      return;
    }

    const text = element.value;
    const caret = element.selectionStart;

    const lineStart = text.lastIndexOf('\n', caret - 1) + 1;

    let lineEnd = text.indexOf('\n', caret);

    if (lineEnd === -1) {
      lineEnd = text.length;
    }

    const line = text.slice(lineStart, lineEnd);

    const stamp = `[${this.formatStamp(this.player.state().currentTime)}]`;

    const newLine = stamp + line.replace(LEADING_STAMPS, '');

    const next = text.slice(0, lineStart) + newLine + text.slice(lineEnd);

    // El cursor pasa al inicio de la línea siguiente (si existe).
    const target = lineEnd < text.length
      ? lineStart + newLine.length + 1
      : lineStart + newLine.length;

    element.value = next;

    this.draft.set(next);

    element.focus();
    element.setSelectionRange(target, target);
  }

  /** Quita todas las marcas de tiempo: queda como texto plano. */
  stripTimes(): void {

    const plain = this.draft()
      .split('\n')
      .map(line => line.replace(LEADING_STAMPS, ''))
      .join('\n');

    this.draft.set(plain);

    this.syncTextarea(plain);
  }

  clearDraft(): void {

    this.draft.set('');

    this.syncTextarea('');
  }

  async pasteFromClipboard(): Promise<void> {

    try {

      const text = await navigator.clipboard.readText();

      if (!text) {
        return;
      }

      this.draft.set(text);

      this.syncTextarea(text);

    } catch {
      // Sin permiso para leer el portapapeles: se pega con Ctrl+V.
      this.editor()?.nativeElement.focus();
    }
  }

  togglePlay(): void {
    void this.player.togglePlay();
  }

  onEditorKey(event: KeyboardEvent): void {

    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      this.saveEdit();
      return;
    }

    if (event.altKey && event.key.toLowerCase() === 't') {
      event.preventDefault();
      this.markLine();
      return;
    }

    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.cancelEdit();
    }
  }

  // ===========================================================
  // INTERNOS
  // ===========================================================

  private syncTextarea(value: string): void {

    const element = this.editor()?.nativeElement;

    if (element) {
      element.value = value;
      element.focus();
    }
  }

  private formatStamp(seconds: number): string {

    const safe = Math.max(0, seconds || 0);
    const minutes = Math.floor(safe / 60);
    const rest = safe - minutes * 60;

    return `${String(minutes).padStart(2, '0')}:${rest
      .toFixed(2)
      .padStart(5, '0')}`;
  }
}

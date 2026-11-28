import { Injectable, signal } from '@angular/core';

import { IS_ANDROID, invoke } from '../platform/invoke';

/** Rango permitido: una octava hacia cada lado. */
export const PITCH_MIN = -12;
export const PITCH_MAX = 12;

const STORAGE_KEY = 'musex.pitch.semitones';

/** Espera antes de enviar a Rust mientras se arrastra el control (ms). */
const APPLY_DELAY = 80;

/**
 * Tonalidad de la reproducción.
 *
 * Cambia el tono en semitonos sin alterar la velocidad. El procesado
 * lo hace Rust (afecta a todo el audio) y se puede cambiar mientras
 * suena la canción. El valor se recuerda entre sesiones.
 */
@Injectable({
  providedIn: 'root'
})
export class PitchService {

  private readonly current = signal(this.load());

  /** Semitonos actuales (0 = sin procesar). */
  readonly semitones = this.current.asReadonly();

  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor() {

    // Restablece el tono guardado al iniciar Musex.
    if (this.current() !== 0) {
      void this.apply(this.current());
    }
  }

  set(value: number): void {

    const next = Math.round(
      Math.min(PITCH_MAX, Math.max(PITCH_MIN, value)) * 2
    ) / 2;

    if (next === this.current()) {
      return;
    }

    this.current.set(next);

    this.save(next);

    if (this.timer) {
      clearTimeout(this.timer);
    }

    this.timer = setTimeout(() => {
      this.timer = null;
      void this.apply(next);
    }, APPLY_DELAY);
  }

  reset(): void {
    this.set(0);
  }

  private async apply(semitones: number): Promise<void> {

    if (IS_ANDROID) {
      return;
    }

    try {

      await invoke<void>(
        'set_pitch_semitones',
        { semitones }
      );

    } catch (error) {

      console.error(
        'No se pudo cambiar la tonalidad:',
        error
      );
    }
  }

  private load(): number {

    try {

      const value = Number(localStorage.getItem(STORAGE_KEY));

      return Number.isFinite(value)
        ? Math.min(PITCH_MAX, Math.max(PITCH_MIN, value))
        : 0;

    } catch {

      return 0;
    }
  }

  private save(value: number): void {

    try {
      localStorage.setItem(STORAGE_KEY, String(value));
    } catch {
      // Sin almacenamiento disponible: el tono solo dura la sesión.
    }
  }
}

import { Component, computed, inject } from '@angular/core';

import {
  PITCH_MAX,
  PITCH_MIN,
  PitchService
} from '../../core/services/pitch.service';

/**
 * Control de tonalidad (Musex Sense).
 */
@Component({
  selector: 'app-pitch-card',
  standalone: true,
  templateUrl: './pitch-card.component.html',
  styleUrl: './pitch-card.component.css'
})
export class PitchCardComponent {

  private readonly pitch = inject(PitchService);

  readonly min = PITCH_MIN;
  readonly max = PITCH_MAX;

  readonly semitones = this.pitch.semitones;

  readonly active = computed(() => this.semitones() !== 0);

  /** Texto grande: "+3", "-2" u "Original". */
  readonly label = computed(() => {

    const value = this.semitones();

    if (value === 0) {
      return 'Original';
    }

    const text = Number.isInteger(value)
      ? String(Math.abs(value))
      : Math.abs(value).toFixed(1);

    return `${value > 0 ? '+' : '\u2212'}${text}`;
  });

  /** Relación de frecuencia: 2^(semitonos/12). */
  readonly ratio = computed(() =>
    Math.pow(2, this.semitones() / 12).toFixed(3)
  );

  onInput(event: Event): void {
    this.pitch.set(Number((event.target as HTMLInputElement).value));
  }

  nudge(delta: number): void {
    this.pitch.set(this.semitones() + delta);
  }

  reset(): void {
    this.pitch.reset();
  }
}

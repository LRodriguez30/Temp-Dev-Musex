import {
  Injectable,
  effect,
  inject
} from '@angular/core';

import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

import { IS_ANDROID } from '../platform/invoke';

import { Track } from '../models/track.model';

import { PlayerService } from './player.service';
import { PitchService } from './pitch.service';
import { QueueService } from './queue.service';
import { ConfirmDialogService } from './confirm-dialog.service';
import { DownloadService } from './download.service';
import { SettingsService } from './settings.service';

/** Salto de los botones "adelantar / retroceder" del sistema. */
const MAX_DRIFT_SECONDS = 1.5;

interface RemotePlay {
  trackId: string;
  positionSecs: number;
  playing: boolean;
  queue: string[];
}

/**
 * Puente entre el reproductor de Musex y los controles multimedia
 * de Windows (superposición de volumen, pantalla de bloqueo, teclas
 * multimedia) y la bandeja del sistema.
 *
 * Hacia el sistema:
 *   título, artista, álbum, portada y duración de la canción, estado
 *   play / pausa y posición de la barra de progreso.
 *
 * Desde el sistema:
 *   play, pausa, anterior, siguiente y saltos de posición.
 *
 * Solo actúa en escritorio dentro de Tauri.
 */
@Injectable({
  providedIn: 'root'
})
export class DesktopMediaService {

  private readonly player = inject(PlayerService);
  private readonly queue = inject(QueueService);
  private readonly settings = inject(SettingsService);
  private readonly downloads = inject(DownloadService);
  private readonly confirmDialog = inject(ConfirmDialogService);

  /** Al iniciar, restablece la tonalidad guardada. */
  private readonly pitch = inject(PitchService);

  // Lo último que se envió al sistema
  private trackKey: string | null = null;
  private lastStatus = '';
  private lastPosition = 0;
  private lastPushAt = 0;
  private lastQueueKey = '';

  constructor() {

    const insideTauri =
      typeof window !== 'undefined' &&
      '__TAURI_INTERNALS__' in window;

    if (IS_ANDROID || !insideTauri) {
      return;
    }

    // Sistema → Angular
    void listen<string>(
      'media-control',
      event => this.handleCommand(event.payload)
    );

    // Con la ventana oculta, Rust avisa del final de la canción
    // sin depender de los temporizadores de la interfaz.
    void listen<RemotePlay>(
      'remote-play',
      event => void this.handleRemotePlay(event.payload)
    );

    void listen(
      'musex-audio-ended',
      () => window.__musexAudioEvent?.('ended')
    );

    // Cómo se comporta el botón de cerrar la ventana
    effect(() => {

      const { closeBehavior, closeWarning } =
        this.settings.state();

      void this.send('set_close_behavior', {
        quitOnClose: closeBehavior === 'quit',
        warnOnClose: closeWarning
      });
    });

    // Rust pide confirmar antes de cerrar del todo
    void listen(
      'close-warning',
      () => void this.confirmClose()
    );
    
    // Angular → sistema
    effect(() => this.sync());
  }

  // ===========================================================
  // ANGULAR → SISTEMA
  // ===========================================================

  private sync(): void {

    const state = this.player.state();
    const track = this.player.getCurrentTrack();

    // Nada reproduciéndose.
    if (!state.currentTrackId || !track) {

      if (this.trackKey !== null) {

        this.trackKey = null;
        this.lastStatus = 'stopped';

        void this.send('media_set_playback', {
          status: 'stopped',
          positionSecs: 0
        });

        void this.send('stream_set_now_playing', {
          trackId: null,
          status: 'stopped',
          positionSecs: 0,
          durationSecs: 0,
          queue: []
        });
      }

      return;
    }

    const status = state.playing ? 'playing' : 'paused';
    const now = performance.now();

    // ---- Canción nueva ----

    if (this.trackKey !== track.id) {

      this.trackKey = track.id;

      void this.send('media_set_metadata', {
        title: track.title,
        artist: track.artist,
        album: track.album ?? '',
        coverUrl: this.coverOf(track),
        durationSecs: track.duration ?? 0
      });

      this.pushPlayback(status, state.currentTime, now);

      return;
    }

    // ---- Play / pausa ----

    if (status !== this.lastStatus) {

      this.pushPlayback(status, state.currentTime, now);

      return;
    }

    // ---- Salto de posición ----
    //
    // La posición NO se envía en cada tick: Windows la avanza sola
    // mientras suena. Solo se corrige si se aleja de lo esperado.

    const expected = state.playing
      ? this.lastPosition + (now - this.lastPushAt) / 1000
      : this.lastPosition;

    if (Math.abs(state.currentTime - expected) > MAX_DRIFT_SECONDS) {
      this.pushPlayback(status, state.currentTime, now);
      return;
    }

    // ---- Cambió la cola ----

    if (this.queueKeyOf(state.queue) !== this.lastQueueKey) {
      this.pushNowPlaying(status, state.currentTime, track);
    }
  }

  private pushPlayback(
    status: string,
    position: number,
    now: number
  ): void {

    this.lastStatus = status;
    this.lastPosition = position;
    this.lastPushAt = now;

    void this.send('media_set_playback', {
      status,
      positionSecs: position
    });

    this.pushNowPlaying(status, position, this.player.getCurrentTrack());
  }

  /**
   * Publica a Rust qué suena (para que un teléfono pueda continuarlo).
   */
  private pushNowPlaying(
    status: string,
    position: number,
    track: Track | undefined
  ): void {

    const queue = this.player.state().queue;

    this.lastQueueKey = this.queueKeyOf(queue);

    void this.send('stream_set_now_playing', {
      trackId: track?.id ?? null,
      status,
      positionSecs: position,
      durationSecs: track?.duration ?? 0,
      queue
    });
  }

  /** Huella barata de la cola (longitud + primera + última). */
  private queueKeyOf(queue: string[]): string {
    return `${queue.length}|${queue[0] ?? ''}|${queue[queue.length - 1] ?? ''}`;
  }

  /**
   * Un teléfono pide continuar una canción aquí (Handoff).
   */
  private async handleRemotePlay(request: RemotePlay): Promise<void> {

    if (!this.player.getTrack(request.trackId)) {
      return;
    }

    const known = request.queue.filter(id => this.player.getTrack(id));

    if (known.length > 0) {
      this.queue.setQueue(known);
    }

    await this.player.playTrack(request.trackId, known.length === 0);

    if (request.positionSecs > 1) {
      await this.player.seek(request.positionSecs);
    }

    if (!request.playing) {
      await this.player.togglePlay();
    }
  }

  private async confirmClose(): Promise<void> {

    const activeDownloads =
      this.downloads.queue().filter(
        item =>
          item.status === 'downloading' ||
          item.status === 'pending'
      ).length;

    const notes: string[] = [];

    if (this.player.state().playing) {
      notes.push('La música que está sonando se detendrá.');
    }

    if (activeDownloads > 0) {
      notes.push(
        activeDownloads === 1
          ? 'Hay 1 descarga en curso y se cancelará.'
          : `Hay ${activeDownloads} descargas en curso y se cancelarán.`
      );
    }

    const confirmed = await this.confirmDialog.request({
      title: 'Cerrar Musex',
      message: '¿Quieres cerrar Musex por completo?',
      confirmLabel: 'Cerrar Musex',
      danger: true,
      warning: notes.join(' ')
    });

    if (confirmed) {
      await this.send('quit_app', {});
    }
  }

  private async send(
    command: string,
    args: Record<string, unknown>
  ): Promise<void> {

    try {
      await invoke(command, args);
    } catch (error) {
      console.error(`[Musex] ${command} falló:`, error);
    }
  }

  /**
   * Windows solo puede leer la portada como URL http(s) o file://.
   * Las portadas locales llegan como URL del protocolo asset: se
   * convierten de vuelta a la ruta del archivo.
   */
  private coverOf(track: Track): string {

    const image = track.image;

    if (!image) {
      return '';
    }

    try {

      const url = new URL(image);

      if (url.hostname === 'asset.localhost') {

        const path = decodeURIComponent(
          url.pathname.replace(/^\//, '')
        ).replace(/\\/g, '/');

        return `file:///${encodeURI(path)}`;
      }

      if (url.protocol === 'http:' || url.protocol === 'https:') {
        return image;
      }

    } catch {
      /* no es una URL válida: sin portada */
    }

    return '';
  }

  // ===========================================================
  // SISTEMA → ANGULAR
  // ===========================================================

  private handleCommand(command: string): void {

    const state = this.player.state();

    if (command.startsWith('seek:')) {

      const seconds = Number(command.slice(5));

      if (Number.isFinite(seconds)) {
        void this.player.seek(Math.max(0, seconds));
      }

      return;
    }

    if (command.startsWith('seekby:')) {

      const delta = Number(command.slice(7));

      if (Number.isFinite(delta)) {
        void this.player.seek(
          Math.max(0, state.currentTime + delta)
        );
      }

      return;
    }

    switch (command) {

      case 'play':
        if (!state.playing) void this.player.togglePlay();
        break;

      case 'pause':
        if (state.playing) void this.player.togglePlay();
        break;

      case 'toggle':
        void this.player.togglePlay();
        break;

      case 'next':
        this.player.nextTrack();
        break;

      case 'prev':
        this.player.previousTrack();
        break;
    }
  }
}

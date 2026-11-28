import {
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  signal
} from '@angular/core';

import { RouterOutlet } from '@angular/router';

import { TopBarComponent } from '../../components/top-bar/top-bar.component';
import { SidebarComponent } from '../../components/sidebar/sidebar.component';
import { NowPlayingComponent } from '../../components/now-playing/now-playing.component';
import { BottomPlayerComponent } from '../../components/bottom-player/bottom-player.component';
import { FullPlayerComponent } from '../../components/full-player/full-player.component';
import { ModalComponent } from '../../components/modal/modal.component';
import { ToastContainerComponent } from '../../components/toast-container/toast-container.component';
import { QueuePanelComponent } from '../../components/queue-panel/queue-panel.component';
import { SearchModalComponent } from '../../components/search-modal/search-modal.component';
import { ConfirmDialogComponent } from '../../components/confirm-dialog/confirm-dialog.component';
import { AutoPickBannerComponent } from '../../components/auto-pick-banner/auto-pick-banner.component';

import { PlayerService } from '../../core/services/player.service';
import { LibraryService } from '../../core/services/library.service';
import { PlaylistService } from '../../core/services/playlist.service';
import { NotificationService } from '../../core/services/notification.service';
import { ModalService } from '../../core/services/modal.service';
import { ThemeService } from '../../core/services/theme.service';
import { PlaylistSyncService } from '../../core/services/playlist-sync.service';
import { AndroidMediaService } from '../../core/services/android-media.service';
import { DesktopMediaService } from '../../core/services/desktop-media.service';
import { ListeningStatsService } from '../../core/services/listening-stats.service';
import { EqCurveComponent } from '../../components/eq-curve/eq-curve.component';
import { PlayerHandleComponent } from '../../components/player-handle/player-handle.component';
import { ConnectionDialogService } from '../../core/services/connection-dialog.service';
import { ConfirmDialogService } from '../../core/services/confirm-dialog.service';

import { CoverLayer } from '../../core/services/library.service';

import {
  EqualizerService,
  EqTrack
} from '../../core/services/equalizer.service';

import { Track } from '../../core/models/track.model';

import { convertFileSrc, IS_ANDROID } from '@tauri-apps/api/core';
import { openUrl } from '@tauri-apps/plugin-opener';
import { ThemeSettingsModalComponent } from '../../components/theme-settings-modal/theme-settings-modal.component';


/**
 * =============================================================
 * MAIN LAYOUT
 * =============================================================
 *
 * Layout principal de Musex.
 *
 * Mantiene las zonas persistentes de la aplicación mientras
 * Angular cambia únicamente el contenido del RouterOutlet.
 *
 * Los modales globales son controlados mediante ModalService.
 * MainLayout se encarga de representar el contenido específico
 * de cada modal y ejecutar sus acciones.
 *
 * El editor de ecualización utiliza EqualizerService como única
 * fuente de verdad para el estado del EQ y Sense.
 *
 * Flujo:
 *
 *     Editar canción
 *          ↓
 *     Abrir modal EQ inmediatamente
 *          ↓
 *     EqualizerService prepara preset
 *          ↓
 *     Sense loading dentro del modal
 *          ↓
 *     Editor EQ
 */
@Component({
  selector: 'app-main-layout',
  standalone: true,
  imports: [
    EqCurveComponent,
    PlayerHandleComponent,
    AutoPickBannerComponent,
    RouterOutlet,
    TopBarComponent,
    SidebarComponent,
    NowPlayingComponent,
    BottomPlayerComponent,
    FullPlayerComponent,
    ModalComponent,
    ToastContainerComponent,
    QueuePanelComponent,
    SearchModalComponent,
    ThemeSettingsModalComponent,
    ConfirmDialogComponent
  ],
  templateUrl: './main-layout.component.html',
  styleUrl: './main-layout.component.css'
})
export class MainLayoutComponent {

  readonly isAndroid = IS_ANDROID;

  // =============================================================
  // SERVICIOS
  // =============================================================

  private readonly themeService =
    inject(ThemeService);

  readonly playerService =
    inject(PlayerService);

  private readonly libraryService =
    inject(LibraryService);

  private readonly playlistService =
    inject(PlaylistService);

  private readonly notificationService =
    inject(NotificationService);

  private readonly equalizerService =
    inject(EqualizerService);

  /**
   * Mantiene sincronizadas las playlists con el móvil / escritorio.
   */
  private readonly playlistSync =
    inject(PlaylistSyncService);
  
  /**
   * Controles multimedia de Android (notificación, bloqueo, audífonos).
   */
  private readonly androidMedia =
    inject(AndroidMediaService);

  /**
   * Controles multimedia de Windows y bandeja del sistema.
   */
  private readonly desktopMedia =
    inject(DesktopMediaService);

  /**
   * Registro de escucha para la página de estadísticas.
   */
  private readonly listeningStats =
    inject(ListeningStatsService);
  
  readonly connectionDialogs =
    inject(ConnectionDialogService);
  
  readonly confirmDialog =
    inject(ConfirmDialogService);
  
  /**
   * Estado del ecualizador expuesto al template.
   *
   * EqualizerService es la única fuente de verdad para:
   *
   * - activeTrack
   * - isSenseLoading
   * - senseError
   * - bands
   * - isPlaying
   * - currentTime
   * - etc.
   */
  readonly eqService =
    this.equalizerService;

  readonly modalService =
    inject(ModalService);

  private readonly destroyRef =
    inject(DestroyRef);


  // =============================================================
  // PLAYER STATE
  // =============================================================

  readonly playerState =
    this.playerService.state;

  private static readonly BOTTOM_PLAYER_EXIT_DURATION = 420;

  readonly bottomPlayerMounted =
    signal(false);

  readonly bottomPlayerExiting =
    signal(false);

  private exitTimeoutId:
    ReturnType<typeof setTimeout> | null = null;


  // =============================================================
  // EQUALIZER OPEN REQUEST
  // =============================================================

  /**
   * Identificador de la operación actual de apertura del EQ.
   *
   * Permite invalidar una operación pendiente si el usuario
   * cierra el modal antes de que termine la preparación.
   */
  private eqEditorOpenRequestId =
    0;


  // =============================================================
  // COVER OPTIONS
  // =============================================================

  readonly coverIcons = [
    'music',
    'vinyl',
    'disc',
    'headphones',
    'wave',
    'note'
  ];

  readonly coverColors = [
    '#9CFF00',
    '#00E5FF',
    '#FF4D6D',
    '#A78BFA',
    '#FFB000',
    '#FFFFFF'
  ];


  // =============================================================
  // PLAYLISTS
  // =============================================================

  readonly playlists = computed(() =>
    IS_ANDROID
      ? this.playlistService.localPlaylists()
      : this.playlistService.allPlaylists()
  );


  // =============================================================
  // METADATA EDITOR
  // =============================================================

  /** Canciones con metadatos editados (para "Restaurar original"). */
  readonly metadataEdited =
    this.libraryService.metadataEdited;

  readonly editingTrack =
    signal<Track | null>(null);

  readonly pendingCoverFile =
    signal<File | null>(null);
  
  readonly coverUrlInput = signal('');
  readonly pendingCoverUrl = signal<string | null>(null);
  readonly removeMenuOpen = signal(false);
  readonly coverLayers = signal<{
    url: boolean;
    physical: boolean;
    metadata: boolean;
  } | null>(null);

  readonly pendingCoverPreviewUrl =
    signal<string | null>(null);


  // =============================================================
  // CONSTRUCTOR
  // =============================================================

  constructor() {

    // -----------------------------------------------------------
    // BOTTOM PLAYER
    // -----------------------------------------------------------

    effect(() => {

      const shouldShow =
        this.playerService.hasPlayableContent();


      if (shouldShow) {

        if (this.exitTimeoutId !== null) {

          clearTimeout(
            this.exitTimeoutId
          );

          this.exitTimeoutId = null;
        }

        this.bottomPlayerExiting.set(false);
        this.bottomPlayerMounted.set(true);

        return;
      }


      if (!this.bottomPlayerMounted()) {
        return;
      }


      this.bottomPlayerExiting.set(true);


      this.exitTimeoutId = setTimeout(() => {

        this.bottomPlayerMounted.set(false);
        this.bottomPlayerExiting.set(false);
        this.exitTimeoutId = null;

      }, MainLayoutComponent.BOTTOM_PLAYER_EXIT_DURATION);
    });


    // -----------------------------------------------------------
    // MODAL SCROLL
    // -----------------------------------------------------------

    effect(() => {

      const isOpen =
        this.modalService.state().open;


      if (isOpen) {

        this.lockModalScroll();

      } else {

        this.unlockModalScroll();
      }
    });


    // -----------------------------------------------------------
    // CLEANUP
    // -----------------------------------------------------------

    this.destroyRef.onDestroy(() => {

      if (this.exitTimeoutId !== null) {

        clearTimeout(
          this.exitTimeoutId
        );

        this.exitTimeoutId = null;
      }


      /**
       * Invalida cualquier apertura pendiente.
       */
      this.eqEditorOpenRequestId++;


      this.clearPendingCover();

      this.unlockModalScroll();
    });
  }


  // =============================================================
  // MODAL ANIMATION
  // =============================================================

  onModalAnimationFinished(): void {

    /**
     * Si el modal volvió a abrirse durante la animación
     * de salida, no finalizamos el cierre.
     */
    if (this.modalService.state().open) {
      return;
    }


    this.editingTrack.set(null);

    this.clearPendingCover();


    /**
     * El editor EQ puede mantener reproducción propia.
     *
     * Solo detenemos esa reproducción cuando el modal que acaba
     * de terminar era realmente el editor de ecualización.
     */
    if (
      this.modalService.is('equalizer-editor')
    ) {

      this.equalizerService
        .closeEditor()
        .catch(error => {

          console.error(
            'No se pudo detener la reproducción de ecualización:',
            error
          );

        });
    }


    this.modalService.finishClose();
  }


  // =============================================================
  // CURRENT TRACK
  // =============================================================

  get currentTrack(): Track | null {

    return (
      this.playerService.getCurrentTrack() ??
      null
    );
  }


  // =============================================================
  // MODAL TRACK
  // =============================================================

  get modalTrack(): Track | null {

    const trackId =
      this.modalService.state().trackId;


    if (!trackId) {
      return null;
    }


    return (
      this.libraryService.getTrack(trackId) ??
      null
    );
  }


  // =============================================================
  // OPEN METADATA
  // =============================================================

  openMetadata(track: Track): void {

    this.editingTrack.set({
      ...track
    });

    this.clearPendingCover();

    this.coverUrlInput.set('');
    this.removeMenuOpen.set(false);
    this.coverLayers.set(null);

    this.modalService.open(
      'track-details',
      {
        title: 'Información de la canción',
        trackId: track.id
      }
    );
  }


  // =============================================================
  // CLOSE MODAL
  // =============================================================

  closeModal(): void {

    /**
     * Invalida cualquier apertura pendiente del EQ.
     */
    this.eqEditorOpenRequestId++;


    this.modalService.close();
  }


  // =============================================================
  // TRACK MENU
  // =============================================================

  closeTrackMenu(): void {

    this.modalService.close();
  }


  openTrackDetails(): void {

    const trackId =
      this.modalService.state().trackId;


    if (!trackId) {
      return;
    }


    const track =
      this.libraryService.getTrack(trackId);


    if (!track) {
      return;
    }


    this.editingTrack.set({
      ...track
    });

    this.clearPendingCover();


    this.modalService.open(
      'track-details',
      {
        title: 'Información de la canción',
        trackId
      }
    );
  }


  // =============================================================
  // AI STUDIO
  // =============================================================

  async confirmOpenAiStudio(): Promise<void> {

    this.modalService.close();


    try {

      await openUrl(
        'https://aistudio.google.com/apikey'
      );

    } catch (error) {

      console.error(
        'No se pudo abrir Google AI Studio:',
        error
      );


      this.notificationService.error(
        'No se pudo abrir Google AI Studio.'
      );
    }
  }


  // =============================================================
  // EDITING TRACK
  // =============================================================

  updateEditingField(
    field: keyof Track,
    value: string
  ): void {

    const current =
      this.editingTrack();


    if (!current) {
      return;
    }


    this.editingTrack.set({
      ...current,
      [field]: value
    });
  }


  // =============================================================
  // ADD TO PLAYLIST
  // =============================================================

  /**
   * Abre el selector de playlists para varias canciones
   * seleccionadas desde MusicTable.
   */
  openAddSelectedToPlaylist(
    tracks: Track[]
  ): void {

    if (tracks.length === 0) {
      return;
    }


    this.modalService.openAddSelectedToPlaylist(
      tracks.map(track => track.id)
    );
  }


  /**
   * Agrega la canción o canciones asociadas al modal
   * a la playlist seleccionada.
   *
   * El flujo individual continúa utilizando addTrack().
   * El flujo múltiple utiliza addTracks().
   */
  addTrackToPlaylist(
    playlistId: string
  ): void {

    const modalState =
      this.modalService.state();


    // -----------------------------------------------------------
    // MULTIPLE TRACKS
    // -----------------------------------------------------------

    if (modalState.trackIds.length > 0) {

      try {

        const addedCount = this.playlistService.addTracks(
          playlistId,
          modalState.trackIds
        );


        if (addedCount === 0) {

          this.notificationService.success(
            modalState.trackIds.length === 1
              ? 'Esa canción ya estaba en la playlist.'
              : 'Esas canciones ya estaban en la playlist.'
          );

        } else {

          const skipped =
            new Set(modalState.trackIds).size - addedCount;

          this.notificationService.success(
            (addedCount === 1
              ? 'La canción se agregó a la playlist.'
              : `${addedCount} canciones se agregaron a la playlist.`) +
            (skipped > 0
              ? ` (${skipped} ya estaban incluidas)`
              : '')
          );
        }


        this.modalService.close();

      } catch (error) {

        console.error(
          'Error al agregar las canciones a la playlist:',
          error
        );


        this.notificationService.error(
          'No se pudieron agregar las canciones a la playlist.'
        );
      }


      return;
    }


    // -----------------------------------------------------------
    // SINGLE TRACK
    // -----------------------------------------------------------

    const track =
      this.modalTrack;


    if (!track) {
      return;
    }


    try {

      const added = this.playlistService.addTrack(
        playlistId,
        track.id
      );


      this.notificationService.success(
        added
          ? `"${track.title}" se agregó a la playlist.`
          : `"${track.title}" ya estaba en la playlist.`
      );


      this.modalService.close();

    } catch (error) {

      console.error(
        'Error al agregar la canción a la playlist:',
        error
      );


      this.notificationService.error(
        'No se pudo agregar la canción a la playlist.'
      );
    }
  }


  // =============================================================
  // COVER — IMAGE
  // =============================================================

  onCoverImageSelected(
    event: Event
  ): void {

    const input =
      event.target as HTMLInputElement;


    const file =
      input.files?.[0];


    if (!file) {
      return;
    }


    const validTypes = [
      'image/png',
      'image/jpeg',
      'image/webp'
    ];


    if (!validTypes.includes(file.type)) {

      this.notificationService.error(
        'La portada debe ser PNG, JPG o WEBP.'
      );


      input.value = '';

      return;
    }


    const maxSize =
      10 * 1024 * 1024;


    if (file.size > maxSize) {

      this.notificationService.error(
        'La portada no puede superar los 10 MB.'
      );


      input.value = '';

      return;
    }


    this.clearPendingCover();


    const previewUrl =
      URL.createObjectURL(file);


    this.pendingCoverFile.set(file);

    this.pendingCoverPreviewUrl.set(
      previewUrl
    );


    const current =
      this.editingTrack();


    if (!current) {
      return;
    }


    this.editingTrack.set({

      ...current,

      coverType: 'image',

      image: previewUrl

    });


    input.value = '';
  }


  // =============================================================
  // COVER — REMOVE
  // =============================================================

  removeCover(): void {

    const current =
      this.editingTrack();


    if (!current) {
      return;
    }


    this.clearPendingCover();


    this.editingTrack.set({

      ...current,

      coverType: undefined,

      coverIcon: undefined,

      coverColor: undefined,

      image: ''

    });
  }

  // =============================================================
  // COVER — URL
  // =============================================================

  applyCoverUrl(): void {

    const raw = this.coverUrlInput().trim();

    if (!raw) {
      return;
    }

    let parsed: URL;

    try {
      parsed = new URL(raw);
    } catch {
      this.notificationService.error('La dirección no es válida.');
      return;
    }

    if (
      parsed.protocol !== 'http:' &&
      parsed.protocol !== 'https:'
    ) {
      this.notificationService.error('Usa una dirección http o https.');
      return;
    }

    const probe = new Image();

    probe.onload = () => {

      this.clearPendingCover();
      this.pendingCoverUrl.set(parsed.href);

      const latest = this.editingTrack();

      if (!latest) {
        return;
      }

      this.editingTrack.set({
        ...latest,
        coverType: 'image',
        coverIcon: undefined,
        coverColor: undefined,
        image: parsed.href
      });
    };

    probe.onerror = () => {
      this.notificationService.error(
        'No se pudo cargar una imagen de esa dirección.'
      );
    };

    probe.src = parsed.href;
  }

  // =============================================================
  // COVER — QUITAR POR CAPA
  // =============================================================

  async toggleRemoveMenu(): Promise<void> {

    if (this.removeMenuOpen()) {
      this.removeMenuOpen.set(false);
      return;
    }

    const track = this.editingTrack();

    if (!track) {
      return;
    }

    this.coverLayers.set(null);
    this.removeMenuOpen.set(true);

    this.coverLayers.set(
      await this.libraryService.getCoverLayers(track.id)
    );
  }

  async removeCoverLayer(layer: CoverLayer): Promise<void> {

    const track = this.editingTrack();

    if (!track) {
      return;
    }

    if (layer === 'metadata') {

      const confirmed = await this.confirmDialog.request({
        title: 'Quitar portada de los metadatos',
        message:
          'Se borrará la imagen incrustada dentro del archivo de audio.',
        confirmLabel: 'Quitar',
        danger: true
      });

      if (!confirmed) {
        return;
      }
    }

    try {

      await this.libraryService.removeCoverLayer(track.id, layer);

      this.clearPendingCover();

      // Refleja en el modal lo que quedó después de quitar la capa.
      const updated = this.libraryService.getTrack(track.id);

      const current = this.editingTrack();

      if (current && updated) {
        this.editingTrack.set({
          ...current,
          image: updated.image,
          coverType: updated.coverType,
          coverUrl: updated.coverUrl
        });
      }

      this.coverLayers.set(
        await this.libraryService.getCoverLayers(track.id)
      );

      this.notificationService.success('Portada quitada.');

    } catch (error) {

      this.notificationService.error(
        error instanceof Error
          ? error.message
          : 'No se pudo quitar la portada.'
      );
    }
  }


  // =============================================================
  // COVER — ICON
  // =============================================================

  chooseIconCover(
    icon: string,
    color: string
  ): void {

    const current =
      this.editingTrack();


    if (!current) {
      return;
    }


    this.clearPendingCover();


    this.editingTrack.set({

      ...current,

      coverType: 'icon',

      coverIcon: icon,

      coverColor: color,

      image: ''

    });
  }


  // =============================================================
  // COVER — CLEANUP
  // =============================================================

  clearPendingCover(): void {

    const preview =
      this.pendingCoverPreviewUrl();


    if (preview) {

      URL.revokeObjectURL(
        preview
      );
    }


    this.pendingCoverFile.set(null);

    this.pendingCoverPreviewUrl.set(
      null
    );

    this.pendingCoverUrl.set(null);
  }


  // =============================================================
  // RESTORE METADATA
  // =============================================================

  restoreMetadata(): void {

    const editing =
      this.editingTrack();

    if (!editing) {
      return;
    }

    const original =
      this.libraryService.restoreMetadata(
        editing.id
      );

    if (!original) {
      return;
    }

    this.editingTrack.set({
      ...editing,
      title: original.title,
      artist: original.artist,
      album: original.album,
      genre: original.genre
    });

    this.notificationService.success(
      'Se restauró la información original.'
    );
  }


  // =============================================================
  // SAVE METADATA
  // =============================================================

  async saveMetadata(): Promise<void> {

    const editing =
      this.editingTrack();


    if (!editing) {
      return;
    }


    const original =
      this.libraryService.getTrack(
        editing.id
      );


    if (!original) {

      this.notificationService.error(
        'No se encontró la canción.'
      );

      return;
    }


    try {

      // ---------------------------------------------------------
      // METADATA
      // ---------------------------------------------------------

      this.libraryService.updateMetadata(
        editing.id,
        {
          title: editing.title,
          artist: editing.artist,
          album: editing.album,
          genre: editing.genre
        }
      );


      // ---------------------------------------------------------
      // NEW IMAGE COVER
      // ---------------------------------------------------------

      const pendingFile =
        this.pendingCoverFile();


      if (pendingFile) {

        const coverPath =
          await this.libraryService.saveCover(
            editing.id,
            pendingFile
          );


        this.libraryService.updateCover(
          editing.id,
          {
            coverType: 'image',
            image: this.getImageSrc(
              coverPath
            )
          }
        );
      }

      // ---------------------------------------------------------
      // URL COVER
      // ---------------------------------------------------------

      else if (this.pendingCoverUrl()) {

        const url = this.pendingCoverUrl()!;

        this.libraryService.updateCover(
          editing.id,
          {
            coverType: 'image',
            image: url,
            coverUrl: url
          }
        );
      }

      // ---------------------------------------------------------
      // ICON COVER
      // ---------------------------------------------------------

      else if (
        editing.coverType === 'icon'
      ) {

        this.libraryService.updateCover(
          editing.id,
          {
            coverType: 'icon',
            coverIcon: editing.coverIcon,
            coverColor: editing.coverColor,
            image: undefined
          }
        );
      }


      // ---------------------------------------------------------
      // NO COVER
      // ---------------------------------------------------------

      else if (
        !editing.coverType &&
        !editing.image
      ) {

        this.libraryService.updateCover(
          editing.id,
          {
            coverType: undefined,
            coverIcon: undefined,
            coverColor: undefined,
            image: undefined
          }
        );
      }


      // ---------------------------------------------------------
      // SUCCESS
      // ---------------------------------------------------------

      this.notificationService.success(
        'Información de la canción actualizada.'
      );


      this.modalService.close();

      this.editingTrack.set(null);

      this.clearPendingCover();

    } catch (error) {

      console.error(
        'Error al guardar los metadatos:',
        error
      );


      this.notificationService.error(
        'No se pudieron guardar los cambios.'
      );
    }
  }


  // =============================================================
  // COVER ICON PATH
  // =============================================================

  getCoverIconPath(
    icon: string | undefined
  ): string {

    if (!icon) {
      return '';
    }


    return `assets/icons/covers/${icon}.svg`;
  }


  // =============================================================
  // DURATION
  // =============================================================

  formatDuration(
    duration: number | undefined | null
  ): string {

    if (
      duration === undefined ||
      duration === null ||
      !Number.isFinite(duration)
    ) {

      return '--:--';
    }


    const totalSeconds =
      Math.max(
        0,
        Math.floor(duration)
      );


    const minutes =
      Math.floor(
        totalSeconds / 60
      );


    const seconds =
      totalSeconds % 60;


    return (
      `${minutes}:${seconds
        .toString()
        .padStart(2, '0')}`
    );
  }


  // =============================================================
  // TAURI IMAGE
  // =============================================================

  getImageSrc(
    path: string | null | undefined
  ): string {

    if (!path) {
      return '';
    }


    try {

      return convertFileSrc(path);

    } catch {

      return path;
    }
  }


  // =============================================================
  // MODAL SCROLL
  // =============================================================

  private lockModalScroll(): void {

    document.body.classList.add(
      'modal-open'
    );
  }


  private unlockModalScroll(): void {

    document.body.classList.remove(
      'modal-open'
    );
  }


  // =============================================================
  // EQUALIZER — OPEN EDITOR
  // =============================================================

  async openEqualizerEditor(
    track: EqTrack
  ): Promise<void> {

    if (
      this.equalizerService.isSenseLoading()
    ) {
      return;
    }


    const requestId =
      ++this.eqEditorOpenRequestId;


    try {

      this.modalService.open(
        'equalizer-editor',
        {
          title: 'Ecualizador',
          trackId: track.id
        }
      );


      await this.equalizerService.openEditor(
        track
      );


      if (
        requestId !==
        this.eqEditorOpenRequestId
      ) {

        return;
      }

    } catch (error) {

      console.error(
        'No se pudo preparar el editor de ecualización:',
        error
      );


      if (
        requestId ===
        this.eqEditorOpenRequestId
      ) {

        this.modalService.close();
      }


      this.notificationService.error(
        'No se pudo preparar el ecualizador.'
      );
    }
  }


  // =============================================================
  // EQUALIZER — CLOSE
  // =============================================================

  closeEqualizerEditor(): void {

    this.eqEditorOpenRequestId++;


    this.modalService.close();
  }


  // =============================================================
  // EQUALIZER — PLAYBACK
  // =============================================================

  async toggleEqPlayback(): Promise<void> {

    try {

      await this.equalizerService.togglePlayback();

    } catch (error) {

      console.error(
        'No se pudo cambiar el estado de reproducción del ecualizador:',
        error
      );
    }
  }


  // =============================================================
  // EQUALIZER — SEEK
  // =============================================================

  startEqSeek(): void {

    this.equalizerService.startSeek();
  }


  updateEqSeekPosition(
    seconds: number
  ): void {

    this.equalizerService.updateSeekPosition(
      seconds
    );
  }


  async finishEqSeek(): Promise<void> {

    try {

      await this.equalizerService.finishSeek();

    } catch (error) {

      console.error(
        'No se pudo confirmar la posición del ecualizador:',
        error
      );
    }
  }


  // =============================================================
  // EQUALIZER — TIME
  // =============================================================

  formatEqTime(
    seconds: number
  ): string {

    return this.formatDuration(
      seconds
    );
  }
}
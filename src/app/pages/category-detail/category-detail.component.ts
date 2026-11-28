
import { Component, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';

import { Category } from '../../core/models/category.model';
import { CategoriesService } from '../../core/services/categories.service';
import { NotificationService } from '../../core/services/notification.service';
import { PlayerService } from '../../core/services/player.service';
import { QueueService } from '../../core/services/queue.service';

/**
 * Detalle de una categoría (artista o álbum): sus canciones y su imagen.
 */
@Component({
  selector: 'app-category-detail',
  standalone: true,
  imports: [RouterLink],
  templateUrl: './category-detail.component.html',
  styleUrl: './category-detail.component.css'
})
export class CategoryDetailComponent {

  private readonly route = inject(ActivatedRoute);
  private readonly queue = inject(QueueService);
  private readonly player = inject(PlayerService);
  private readonly notifications = inject(NotificationService);

  readonly service = inject(CategoriesService);

  private readonly params = toSignal(
    this.route.paramMap,
    { initialValue: this.route.snapshot.paramMap }
  );

  readonly category = computed<Category | undefined>(() => {

    const params = this.params();
    const kind = params.get('kind');
    const slug = params.get('slug');

    if ((kind !== 'artist' && kind !== 'album') || !slug) {
      return undefined;
    }

    return this.service.find(kind, slug);
  });

  readonly tracks = computed(() => {

    const category = this.category();

    return category ? this.service.tracksOf(category) : [];
  });

  readonly currentTrackId = computed(
    () => this.player.state().currentTrackId
  );

  readonly canUseDesktopTools = this.service.canUseDesktopTools;

  // ===========================================================
  // IMAGE MENU
  // ===========================================================

  readonly menuOpen = signal(false);
  readonly urlOpen = signal(false);
  readonly urlValue = signal('');
  readonly busy = signal(false);

  // ===========================================================
  // PLAYBACK
  // ===========================================================

  play(startId?: string): void {

    const ids = this.tracks().map(track => track.id);

    if (ids.length === 0) {
      return;
    }

    this.start(ids, startId ?? ids[0]);
  }

  shuffle(): void {

    const ids = this.tracks().map(track => track.id);

    if (ids.length === 0) {
      return;
    }

    for (let index = ids.length - 1; index > 0; index--) {

      const other = Math.floor(Math.random() * (index + 1));

      [ids[index], ids[other]] = [ids[other], ids[index]];
    }

    this.start(ids, ids[0]);
  }

  private start(ids: string[], first: string): void {

    this.queue.setQueue(ids);

    this.player.syncQueue();

    void this.player.playTrack(first);
  }

  // ===========================================================
  // IMAGE MANAGEMENT
  // ===========================================================

  toggleMenu(): void {

    this.menuOpen.update(open => !open);
    this.urlOpen.set(false);
  }

  async autoImage(): Promise<void> {

    const category = this.category();

    if (!category || this.busy()) {
      return;
    }

    this.menuOpen.set(false);
    this.busy.set(true);

    const found = await this.service.findImage(category);

    this.busy.set(false);

    if (!found) {

      this.notifications.info(
        'No se encontró una imagen',
        'Prueba pegando una dirección web o subiendo tu propia imagen.'
      );
    }
  }

  openUrl(): void {

    this.menuOpen.set(false);
    this.urlOpen.set(true);
  }

  setUrl(event: Event): void {
    this.urlValue.set((event.target as HTMLInputElement).value);
  }

  async applyUrl(): Promise<void> {

    const category = this.category();
    const url = this.urlValue().trim();

    if (!category || !url || this.busy()) {
      return;
    }

    this.busy.set(true);

    const saved = await this.service.imageFromUrl(category, url);

    this.busy.set(false);

    if (saved) {
      this.urlOpen.set(false);
      this.urlValue.set('');
    }
  }

  async onFile(event: Event): Promise<void> {

    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];

    // Permite elegir el mismo archivo otra vez.
    input.value = '';

    const category = this.category();

    this.menuOpen.set(false);

    if (!file || !category) {
      return;
    }

    if (!file.type.startsWith('image/')) {

      this.notifications.warning(
        'Archivo no válido',
        'Elige una imagen JPG, PNG o WebP.'
      );

      return;
    }

    this.busy.set(true);

    await this.service.uploadImage(category, file);

    this.busy.set(false);
  }

  removeImage(): void {

    const category = this.category();

    if (category) {
      this.service.clearImage(category);
    }

    this.menuOpen.set(false);
  }

  // ===========================================================
  // FORMATTING
  // ===========================================================

  initial(name: string): string {
    return name.trim().charAt(0).toUpperCase() || '?';
  }

  formatTime(seconds: number): string {

    const total = Math.max(0, Math.round(seconds || 0));
    const minutes = Math.floor(total / 60);
    const rest = String(total % 60).padStart(2, '0');

    return `${minutes}:${rest}`;
  }

  formatTotal(seconds: number): string {

    const minutes = Math.round((seconds || 0) / 60);

    if (minutes < 60) {
      return `${minutes} min`;
    }

    const hours = Math.floor(minutes / 60);

    return `${hours} h ${String(minutes % 60).padStart(2, '0')} min`;
  }
}

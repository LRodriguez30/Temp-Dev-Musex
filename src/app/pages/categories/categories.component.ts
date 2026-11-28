import { Component, computed, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';

import { Category, CategoryKind } from '../../core/models/category.model';
import { CategoriesService } from '../../core/services/categories.service';
import { SenseService } from '../../core/services/sense.service';

type SortMode = 'name' | 'count';

/**
 * Categorías de la biblioteca: artistas y álbumes.
 */
@Component({
  selector: 'app-categories',
  standalone: true,
  imports: [RouterLink],
  templateUrl: './categories.component.html',
  styleUrl: './categories.component.css'
})
export class CategoriesComponent {

  readonly service = inject(CategoriesService);
  private readonly sense = inject(SenseService);
  private readonly router = inject(Router);

  readonly tab = signal<CategoryKind>('artist');
  readonly query = signal('');
  readonly sort = signal<SortMode>('name');
  readonly sortMenuOpen = signal(false);

  /** Aplicar también el título limpio que propone Sense. */
  readonly includeTitles = signal(true);

  readonly canUseDesktopTools = this.service.canUseDesktopTools;

  readonly artistCount = computed(() => this.service.artists().length);
  readonly albumCount = computed(() => this.service.albums().length);

  readonly items = computed<Category[]>(() => {

    const source = this.tab() === 'artist'
      ? this.service.artists()
      : this.service.albums();

    const text = this.query().trim().toLowerCase();

    const filtered = text
      ? source.filter(category =>
          category.name.toLowerCase().includes(text) ||
          (category.artist ?? '').toLowerCase().includes(text)
        )
      : source;

    return this.sort() === 'count'
      ? [...filtered].sort((a, b) => b.count - a.count)
      : filtered;
  });

  /** Sense listo para analizar la biblioteca. */
  readonly senseReady = computed(() => {

    const settings = this.sense.settings();

    return (
      settings.enabled &&
      settings.hasApiKey &&
      settings.capabilities.libraryAnalysis
    );
  });

  readonly selectedProposals = computed(
    () => this.service.proposals().filter(item => item.selected).length
  );

  readonly detectPercent = computed(() => {

    const progress = this.service.detectProgress();

    return progress.total === 0
      ? 0
      : Math.round((progress.done / progress.total) * 100);
  });

  readonly imagePercent = computed(() => {

    const job = this.service.imageJob();

    return job.total === 0
      ? 0
      : Math.round((job.done / job.total) * 100);
  });

  setQuery(event: Event): void {
    this.query.set((event.target as HTMLInputElement).value);
  }

  setSort(value: SortMode): void {
    this.sort.set(value);
    this.sortMenuOpen.set(false);
  }

  initial(name: string): string {
    return name.trim().charAt(0).toUpperCase() || '?';
  }

  trackLabel(count: number): string {
    return count === 1 ? '1 canción' : `${count} canciones`;
  }

  confidenceLabel(value: number): string {
    return `${Math.round(value * 100)}%`;
  }

  findImages(): void {
    void this.service.findMissingImages(this.tab());
  }

  detect(scope: 'pending' | 'all'): void {
    void this.service.detect(scope);
  }

  apply(): void {
    this.service.applyProposals(this.includeTitles());
  }

  reloadCategories(): void {
    void this.router.navigateByUrl('/', { skipLocationChange: true }).then(() => {
      this.router.navigate(['/categories']);
    });
  }
}

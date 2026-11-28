import {
  Component,
  DestroyRef,
  ElementRef,
  computed,
  inject,
  signal,
  viewChild
} from '@angular/core';

import {
  NotificationService
} from '../../core/services/notification.service';

import {
  SettingsService
} from '../../core/services/settings.service';

@Component({
  selector: 'app-toast-container',
  standalone: true,
  imports: [],
  templateUrl: './toast-container.component.html',
  styleUrl: './toast-container.component.css'
})
export class ToastContainerComponent {

  private readonly notificationService =
    inject(NotificationService);

  private readonly settingsService =
    inject(SettingsService);

  readonly notifications =
    this.notificationService.items;

  readonly pendingCount =
    this.notificationService.pendingCount;

  private readonly wrap =
    viewChild<ElementRef<HTMLElement>>('wrap');

  private readonly leavingIds =
    new Set<string>();

  /** El cursor está sobre la zona de las notificaciones. */
  private readonly cursorNear = signal(false);

  /** Modo transparente fijo, o modo "esquivar" con el cursor cerca. */
  readonly ghost = computed(() => {

    const mode = this.settingsService.state().toastMode;

    if (mode === 'transparent') {
      return true;
    }

    return mode === 'dodge' && this.cursorNear();
  });

  readonly showClearAll = computed(() =>
    this.notifications().length + this.pendingCount() > 1
  );

  constructor() {

    const onMove = (event: MouseEvent): void => {

      const element = this.wrap()?.nativeElement;

      if (!element || this.notifications().length === 0) {
        this.cursorNear.set(false);
        return;
      }

      const margin = 24;
      const rect = element.getBoundingClientRect();

      this.cursorNear.set(
        event.clientX >= rect.left - margin &&
        event.clientX <= rect.right + margin &&
        event.clientY >= rect.top - margin &&
        event.clientY <= rect.bottom + margin
      );
    };

    document.addEventListener('mousemove', onMove, { passive: true });

    inject(DestroyRef).onDestroy(() =>
      document.removeEventListener('mousemove', onMove)
    );
  }

  isLeaving(notificationId: string): boolean {
    return this.leavingIds.has(notificationId);
  }

  dismiss(notificationId: string): void {

    if (this.leavingIds.has(notificationId)) {
      return;
    }

    this.leavingIds.add(notificationId);

    setTimeout(() => {

      this.notificationService.remove(notificationId);
      this.leavingIds.delete(notificationId);

    }, 220);
  }

  clearAll(): void {
    this.leavingIds.clear();
    this.notificationService.clear();
  }
}
import { Injectable, computed, inject, signal } from '@angular/core';
import { SettingsService } from './settings.service';

export type NotificationType =
  | 'success'
  | 'info'
  | 'warning'
  | 'error';

export interface Notification {
  id: string;
  type: NotificationType;
  title: string;
  message?: string;
  duration: number;
}

@Injectable({
  providedIn: 'root'
})
export class NotificationService {

  private readonly settings = inject(SettingsService);

  /** Notificaciones visibles ahora mismo. */
  private readonly visible = signal<Notification[]>([]);

  /** Notificaciones esperando su turno. */
  private readonly queue = signal<Notification[]>([]);

  private readonly timers = new Map<string, number>();

  readonly items = this.visible.asReadonly();

  readonly pendingCount = computed(() => this.queue().length);

  show(
    type: NotificationType,
    title: string,
    message = '',
    duration = 3500
  ): void {

    const duplicated = [...this.visible(), ...this.queue()].some(
      n =>
        n.type === type &&
        n.title === title &&
        (n.message ?? '') === message
    );

    if (duplicated) {
      return;
    }

    this.queue.update(items => [
      ...items,
      { id: this.generateId(), type, title, message, duration }
    ]);

    this.pump();
  }

  success(title: string, message = '', duration = 3500): void {
    this.show('success', title, message, duration);
  }

  info(title: string, message = '', duration = 3500): void {
    this.show('info', title, message, duration);
  }

  warning(title: string, message = '', duration = 3500): void {
    this.show('warning', title, message, duration);
  }

  error(title: string, message = '', duration = 4500): void {
    this.show('error', title, message, duration);
  }

  remove(notificationId: string): void {

    const timer = this.timers.get(notificationId);

    if (timer !== undefined) {
      window.clearTimeout(timer);
      this.timers.delete(notificationId);
    }

    this.visible.update(items =>
      items.filter(n => n.id !== notificationId)
    );

    this.queue.update(items =>
      items.filter(n => n.id !== notificationId)
    );

    this.pump();
  }

  /** Quita las visibles y las que esperan en cola. */
  clear(): void {

    this.timers.forEach(timer => window.clearTimeout(timer));
    this.timers.clear();

    this.visible.set([]);
    this.queue.set([]);
  }

  /** Pasa de la cola a visibles mientras haya espacio. */
  private pump(): void {

    const max = Math.max(
      1,
      this.settings.state().toastMaxVisible ?? 3
    );

    while (
      this.visible().length < max &&
      this.queue().length > 0
    ) {

      const [next, ...rest] = this.queue();

      this.queue.set(rest);
      this.visible.update(items => [...items, next]);

      if (next.duration > 0) {
        this.timers.set(
          next.id,
          window.setTimeout(
            () => this.remove(next.id),
            next.duration
          )
        );
      }
    }
  }

  private generateId(): string {
    return `notification-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2, 8)}`;
  }
}
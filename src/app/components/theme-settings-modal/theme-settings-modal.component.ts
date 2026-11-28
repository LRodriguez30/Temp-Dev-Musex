import { Component, EventEmitter, inject, Output } from '@angular/core';
import { ThemeService } from '../../core/services/theme.service';
import { SettingsService } from '../../core/services/settings.service';
import { HistoryService } from '../../core/services/history.service';
import { NotificationService } from '../../core/services/notification.service';

@Component({
  selector: 'app-theme-settings-modal',
  standalone: true,
  imports: [],
  templateUrl: './theme-settings-modal.component.html'
})
export class ThemeSettingsModalComponent {
  private readonly themeService = inject(ThemeService);
  readonly theme = this.themeService.currentTheme;

  private readonly settingsService = inject(SettingsService);
  private readonly historyService = inject(HistoryService);
  private readonly notificationService = inject(NotificationService);

  readonly settings = this.settingsService.state;

  readonly graceOptions = [3, 5, 10, 15];

  readonly toastModes: {
    value: 'normal' | 'transparent' | 'dodge';
    label: string;
  }[] = [
    { value: 'dodge', label: 'Inteligente (se apartan al acercar el cursor)' },
    { value: 'transparent', label: 'Siempre transparentes' },
    { value: 'normal', label: 'Normales' }
  ];

  readonly toastMaxOptions = [1, 2, 3, 4, 5];

  setToastMode(value: string): void {
    this.settingsService.setToastMode(
      value as 'normal' | 'transparent' | 'dodge'
    );
  }

  setToastMax(value: string): void {
    this.settingsService.setToastMaxVisible(Number(value));
  }

  @Output() closed = new EventEmitter<void>();

  toggleAutoPick(): void {
    this.settingsService.setAutoPick(!this.settings().autoPick);
  }

  setGrace(value: string): void {
    this.settingsService.setAutoPickGraceSeconds(Number(value));
  }

  clearHistory(): void {
    this.historyService.clearHistory();
    this.notificationService.info('Historial de escucha borrado.');
  }

  setCloseBehavior(value: string): void {
    this.settingsService.setCloseBehavior(
      value === 'quit' ? 'quit' : 'background'
    );
  }

  setCloseWarning(checked: boolean): void {
    this.settingsService.setCloseWarning(checked);
  }

  setAccent(color: string): void {
    this.themeService.setAccentColor(color);
  }

  reset(): void {
    this.themeService.resetTheme();
  }
}
import { Injectable, inject } from '@angular/core';

import { IS_ANDROID, invoke } from '../platform/invoke';
import { LibraryService } from './library.service';
import { NotificationService } from './notification.service';

export type ArchiveRootId = 'music' | 'downloads';

export interface ArchiveRoot {
  id: ArchiveRootId;
  name: string;
  path: string;
}

export interface ArchiveFolder {
  name: string;
  relative: string;
  folders: number;
  files: number;
}

export interface ArchiveFile {
  name: string;
  relative: string;
  size: number;
  /** Milisegundos desde 1970. */
  modified: number;
  extension: string;
  kind: 'audio' | 'image' | 'other';
  /** ID de la biblioteca (solo audio dentro de «Música»). */
  trackId: string | null;
}

export interface ArchiveListing {
  root: ArchiveRootId;
  relative: string;
  parent: string | null;
  folders: ArchiveFolder[];
  files: ArchiveFile[];
}

export interface ArchiveItem {
  root: ArchiveRootId;
  relative: string;
}

export interface IdChange {
  from: string;
  to: string;
}

export interface ArchiveReport {
  processed: number;
  skipped: { path: string; reason: string }[];
  idChanges: IdChange[];
  removedIds: string[];
  newRelative: string | null;
}

/** Los ID de canción son `track-` + 16 dígitos hexadecimales. */
const TRACK_ID = /track-[0-9a-f]{16}/g;

/**
 * Archivero: gestión de las carpetas de Musex (música y descargas).
 *
 * Rust hace las operaciones sobre el disco y valida todas las rutas.
 * Como el ID de una canción es un hash de su ruta, mover o renombrar
 * una canción cambia su ID: aquí se actualizan todas las referencias
 * guardadas (playlists, favoritos, historial, letras, metadatos…).
 */
@Injectable({
  providedIn: 'root'
})
export class ArchiveService {

  private readonly library = inject(LibraryService);
  private readonly notifications = inject(NotificationService);

  /** El Archivero trabaja sobre las carpetas del escritorio. */
  readonly available = !IS_ANDROID;

  roots(): Promise<ArchiveRoot[]> {
    return invoke<ArchiveRoot[]>('archive_roots');
  }

  list(root: ArchiveRootId, relative: string): Promise<ArchiveListing> {
    return invoke<ArchiveListing>('archive_list', { root, relative });
  }

  createFolder(
    root: ArchiveRootId,
    relative: string,
    name: string
  ): Promise<string> {
    return invoke<string>('archive_create_folder', { root, relative, name });
  }

  rename(
    root: ArchiveRootId,
    relative: string,
    newName: string
  ): Promise<ArchiveReport> {
    return invoke<ArchiveReport>(
      'archive_rename',
      { root, relative, newName }
    );
  }

  move(
    items: ArchiveItem[],
    targetRoot: ArchiveRootId,
    targetRelative: string
  ): Promise<ArchiveReport> {
    return invoke<ArchiveReport>(
      'archive_move',
      { items, targetRoot, targetRelative }
    );
  }

  delete(items: ArchiveItem[]): Promise<ArchiveReport> {
    return invoke<ArchiveReport>('archive_delete', { items });
  }

  /**
   * Aplica el resultado de una operación a toda la aplicación.
   *
   * - Si hubo canciones con ID nuevo: se actualizan las referencias
   *   guardadas y Musex se recarga para que todos los servicios las
   *   lean otra vez. Devuelve true.
   * - Si no: solo se vuelve a escanear la biblioteca.
   */
  async finish(report: ArchiveReport): Promise<boolean> {

    if (report.idChanges.length > 0) {

      this.remapStoredIds(report.idChanges);

      this.notifications.info(
        'Actualizando Musex…',
        'Se recargará para aplicar los cambios a playlists y favoritos.'
      );

      setTimeout(() => window.location.reload(), 900);

      return true;
    }

    if (
      report.processed > 0 ||
      report.removedIds.length > 0
    ) {

      try {
        await this.library.scanLocal();
      } catch (error) {
        console.error('No se pudo actualizar la biblioteca:', error);
      }
    }

    return false;
  }

  /**
   * Cambia los ID antiguos por los nuevos en todo el almacenamiento
   * local. Los ID son cadenas únicas, así que se reemplazan en el
   * texto de cada valor sin importar su estructura.
   */
  remapStoredIds(changes: IdChange[]): number {

    const map = new Map(changes.map(change => [change.from, change.to]));

    let touched = 0;

    try {

      for (let index = 0; index < localStorage.length; index++) {

        const key = localStorage.key(index);

        if (!key) {
          continue;
        }

        const raw = localStorage.getItem(key);

        if (!raw || !raw.includes('track-')) {
          continue;
        }

        const next = raw.replace(TRACK_ID, id => map.get(id) ?? id);

        if (next !== raw) {
          localStorage.setItem(key, next);
          touched++;
        }
      }

    } catch (error) {

      console.error('No se pudieron actualizar las referencias:', error);
    }

    return touched;
  }
}

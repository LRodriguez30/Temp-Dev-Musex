import {
  Component,
  OnInit,
  computed,
  inject,
  signal
} from '@angular/core';

import { Track } from '../../core/models/track.model';
import {
  ArchiveFile,
  ArchiveFolder,
  ArchiveItem,
  ArchiveListing,
  ArchiveReport,
  ArchiveRoot,
  ArchiveRootId,
  ArchiveService
} from '../../core/services/archive.service';
import { ConfirmDialogService } from '../../core/services/confirm-dialog.service';
import { LibraryService } from '../../core/services/library.service';
import { NotificationService } from '../../core/services/notification.service';
import { PlayerService } from '../../core/services/player.service';

type SortKey = 'name' | 'size' | 'modified';

/** Fila de la lista (una carpeta o un archivo). */
export interface ArchiveRow {
  kind: 'folder' | 'file';
  name: string;
  relative: string;
  size: number;
  modified: number;
  folder?: ArchiveFolder;
  file?: ArchiveFile;
}

/** Fila del árbol de carpetas. */
export interface TreeRow {
  key: string;
  name: string;
  relative: string;
  depth: number;
  open: boolean;
  expandable: boolean;
}

interface Editing {
  mode: 'new' | 'rename';
  /** Elemento que se renombra (vacío al crear). */
  relative: string;
  value: string;
}

/**
 * Archivero: organiza la música entre carpetas.
 *
 * Árbol de carpetas a la izquierda, contenido a la derecha. Se puede
 * arrastrar elementos a una carpeta (de la lista, del árbol o de la
 * ruta), o usar Cortar y Pegar.
 */
@Component({
  selector: 'app-archive',
  standalone: true,
  templateUrl: './archive.component.html',
  styleUrl: './archive.component.css'
})
export class ArchiveComponent implements OnInit {

  readonly service = inject(ArchiveService);

  private readonly library = inject(LibraryService);
  private readonly player = inject(PlayerService);
  private readonly confirmDialog = inject(ConfirmDialogService);
  private readonly notifications = inject(NotificationService);

  readonly roots = signal<ArchiveRoot[]>([]);
  readonly root = signal<ArchiveRootId>('music');
  readonly relative = signal('');

  readonly listing = signal<ArchiveListing | null>(null);
  readonly loading = signal(false);
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);

  // ----- Selección y vista -----

  readonly selected = signal<ReadonlySet<string>>(new Set());
  readonly filter = signal('');
  readonly sortKey = signal<SortKey>('name');
  readonly sortDesc = signal(false);

  private anchor: string | null = null;

  // ----- Edición, portapapeles y arrastre -----

  readonly editing = signal<Editing | null>(null);
  readonly clipboard = signal<ArchiveItem[] | null>(null);
  readonly dropTarget = signal<string | null>(null);

  private dragging: ArchiveItem[] = [];

  // ----- Árbol -----

  readonly expanded = signal<ReadonlySet<string>>(new Set());
  private readonly branches = signal<ReadonlyMap<string, ArchiveFolder[]>>(new Map());

  // ===========================================================
  // DERIVADOS
  // ===========================================================

  readonly rootName = computed(
    () => this.roots().find(root => root.id === this.root())?.name ?? ''
  );

  readonly crumbs = computed(() => {

    const parts = this.relative().split('/').filter(Boolean);

    const crumbs = [{ name: this.rootName(), relative: '' }];

    parts.forEach((part, index) => {
      crumbs.push({
        name: part,
        relative: parts.slice(0, index + 1).join('/')
      });
    });

    return crumbs;
  });

  readonly rows = computed<ArchiveRow[]>(() => {

    const listing = this.listing();

    if (!listing) {
      return [];
    }

    const text = this.filter().trim().toLowerCase();
    const direction = this.sortDesc() ? -1 : 1;
    const key = this.sortKey();

    const folders: ArchiveRow[] = listing.folders
      .filter(folder => !text || folder.name.toLowerCase().includes(text))
      .map(folder => ({
        kind: 'folder' as const,
        name: folder.name,
        relative: folder.relative,
        size: 0,
        modified: 0,
        folder
      }));

    const files: ArchiveRow[] = listing.files
      .filter(file => !text || file.name.toLowerCase().includes(text))
      .map(file => ({
        kind: 'file' as const,
        name: file.name,
        relative: file.relative,
        size: file.size,
        modified: file.modified,
        file
      }));

    const compare = (a: ArchiveRow, b: ArchiveRow): number => {

      if (key === 'size') {
        return (a.size - b.size) * direction;
      }

      if (key === 'modified') {
        return (a.modified - b.modified) * direction;
      }

      return a.name.localeCompare(b.name, 'es', { sensitivity: 'base' }) * direction;
    };

    // Las carpetas siempre van primero.
    folders.sort((a, b) =>
      a.name.localeCompare(b.name, 'es', { sensitivity: 'base' }) *
      (key === 'name' ? direction : 1)
    );

    files.sort(compare);

    return [...folders, ...files];
  });

  readonly selectedRows = computed(
    () => this.rows().filter(row => this.selected().has(row.relative))
  );

  readonly selectedBytes = computed(
    () => this.selectedRows().reduce((total, row) => total + row.size, 0)
  );

  readonly allSelected = computed(
    () => this.rows().length > 0 &&
      this.rows().every(row => this.selected().has(row.relative))
  );

  readonly treeRows = computed<TreeRow[]>(() => {

    const root = this.root();
    const expanded = this.expanded();
    const branches = this.branches();

    const rows: TreeRow[] = [];

    const walk = (
      relative: string,
      name: string,
      depth: number,
      expandable: boolean
    ): void => {

      const key = `${root}:${relative}`;
      const open = expanded.has(key);

      rows.push({ key, name, relative, depth, open, expandable });

      if (!open) {
        return;
      }

      for (const child of branches.get(key) ?? []) {
        walk(child.relative, child.name, depth + 1, child.folders > 0);
      }
    };

    walk('', this.rootName(), 0, true);

    return rows;
  });

  // ===========================================================
  // CICLO DE VIDA
  // ===========================================================

  async ngOnInit(): Promise<void> {

    if (!this.service.available) {
      return;
    }

    try {

      this.roots.set(await this.service.roots());

      await this.go('music', '');

    } catch (error) {

      this.error.set(this.messageOf(error));
    }
  }

  // ===========================================================
  // NAVEGACIÓN
  // ===========================================================

  async switchRoot(root: ArchiveRootId): Promise<void> {

    if (root === this.root() && this.listing()) {
      return;
    }

    this.branches.set(new Map());
    this.expanded.set(new Set());

    await this.go(root, '');
  }

  async open(relative: string): Promise<void> {
    await this.go(this.root(), relative);
  }

  async goUp(): Promise<void> {

    const parent = this.listing()?.parent;

    if (parent !== null && parent !== undefined) {
      await this.open(parent);
    }
  }

  async refresh(): Promise<void> {

    this.branches.set(new Map());

    await this.go(this.root(), this.relative());
  }

  private async go(root: ArchiveRootId, relative: string): Promise<void> {

    this.loading.set(true);
    this.error.set(null);

    try {

      const listing = await this.service.list(root, relative);

      this.root.set(root);
      this.relative.set(listing.relative);
      this.listing.set(listing);

      this.selected.set(new Set());
      this.anchor = null;
      this.filter.set('');
      this.editing.set(null);

      // Este listado ya trae las subcarpetas de la carpeta actual.
      this.setBranch(root, listing.relative, listing.folders);

      // Abre en el árbol todo el camino hasta aquí.
      const next = new Set(this.expanded());

      next.add(`${root}:`);

      const parts = listing.relative.split('/').filter(Boolean);

      parts.forEach((_, index) => {
        next.add(`${root}:${parts.slice(0, index + 1).join('/')}`);
      });

      this.expanded.set(next);

      await this.loadMissingBranches(root, parts);

    } catch (error) {

      this.error.set(this.messageOf(error));

    } finally {

      this.loading.set(false);
    }
  }

  // ===========================================================
  // ÁRBOL
  // ===========================================================

  private setBranch(
    root: ArchiveRootId,
    relative: string,
    folders: ArchiveFolder[]
  ): void {

    const next = new Map(this.branches());

    next.set(`${root}:${relative}`, folders);

    this.branches.set(next);
  }

  /** Carga las ramas de los antepasados que aún no se conocen. */
  private async loadMissingBranches(
    root: ArchiveRootId,
    parts: string[]
  ): Promise<void> {

    const paths = ['', ...parts.map(
      (_, index) => parts.slice(0, index + 1).join('/')
    )];

    for (const path of paths) {

      if (this.branches().has(`${root}:${path}`)) {
        continue;
      }

      try {

        const listing = await this.service.list(root, path);

        this.setBranch(root, path, listing.folders);

      } catch {
        // Si una rama no carga, el árbol simplemente no la muestra.
      }
    }
  }

  async toggleBranch(row: TreeRow, event: Event): Promise<void> {

    event.stopPropagation();

    const next = new Set(this.expanded());

    if (next.has(row.key)) {

      next.delete(row.key);
      this.expanded.set(next);

      return;
    }

    next.add(row.key);
    this.expanded.set(next);

    if (!this.branches().has(row.key)) {

      try {

        const listing = await this.service.list(this.root(), row.relative);

        this.setBranch(this.root(), row.relative, listing.folders);

      } catch (error) {

        this.notifications.error(this.messageOf(error));
      }
    }
  }

  // ===========================================================
  // SELECCIÓN
  // ===========================================================

  onRowClick(row: ArchiveRow, event: MouseEvent): void {

    const rows = this.rows();

    if (event.shiftKey && this.anchor) {

      const from = rows.findIndex(item => item.relative === this.anchor);
      const to = rows.findIndex(item => item.relative === row.relative);

      if (from >= 0 && to >= 0) {

        const range = rows.slice(Math.min(from, to), Math.max(from, to) + 1);

        this.selected.set(new Set(range.map(item => item.relative)));

        return;
      }
    }

    if (event.ctrlKey || event.metaKey) {
      this.toggle(row);
      return;
    }

    this.selected.set(new Set([row.relative]));
    this.anchor = row.relative;
  }

  toggle(row: ArchiveRow): void {

    const next = new Set(this.selected());

    if (next.has(row.relative)) {
      next.delete(row.relative);
    } else {
      next.add(row.relative);
    }

    this.selected.set(next);
    this.anchor = row.relative;
  }

  toggleAll(): void {

    this.selected.set(
      this.allSelected()
        ? new Set()
        : new Set(this.rows().map(row => row.relative))
    );
  }

  private itemsOf(rows: ArchiveRow[]): ArchiveItem[] {
    return rows.map(row => ({ root: this.root(), relative: row.relative }));
  }

  // ===========================================================
  // ABRIR Y REPRODUCIR
  // ===========================================================

  activate(row: ArchiveRow): void {

    if (row.kind === 'folder') {
      void this.open(row.relative);
      return;
    }

    const trackId = row.file?.trackId;

    if (trackId && this.library.getTrack(trackId)) {
      void this.player.playTrack(trackId);
    }
  }

  trackOf(row: ArchiveRow): Track | undefined {

    const trackId = row.file?.trackId;

    return trackId ? this.library.getTrack(trackId) : undefined;
  }

  // ===========================================================
  // CREAR Y RENOMBRAR
  // ===========================================================

  newFolder(): void {

    this.selected.set(new Set());

    this.editing.set({
      mode: 'new',
      relative: '',
      value: 'Nueva carpeta'
    });
  }

  startRename(): void {

    const [row] = this.selectedRows();

    if (!row || this.selectedRows().length !== 1) {
      return;
    }

    this.editing.set({
      mode: 'rename',
      relative: row.relative,
      value: row.name
    });
  }

  setEditValue(event: Event): void {

    const current = this.editing();

    if (current) {

      this.editing.set({
        ...current,
        value: (event.target as HTMLInputElement).value
      });
    }
  }

  cancelEdit(): void {
    this.editing.set(null);
  }

  async commitEdit(): Promise<void> {

    const edit = this.editing();

    if (!edit || this.busy()) {
      return;
    }

    const value = edit.value.trim();

    if (!value) {
      this.editing.set(null);
      return;
    }

    this.busy.set(true);

    try {

      if (edit.mode === 'new') {

        await this.service.createFolder(this.root(), this.relative(), value);

        this.editing.set(null);

        await this.refresh();

      } else if (value !== edit.relative.split('/').pop()) {

        const report = await this.service.rename(this.root(), edit.relative, value);

        this.editing.set(null);

        await this.afterReport(report, 'Se renombró');

      } else {

        this.editing.set(null);
      }

    } catch (error) {

      this.notifications.error(this.messageOf(error));

    } finally {

      this.busy.set(false);
    }
  }

  // ===========================================================
  // MOVER (cortar y pegar, arrastrar)
  // ===========================================================

  cut(): void {

    const items = this.itemsOf(this.selectedRows());

    if (items.length > 0) {

      this.clipboard.set(items);

      this.notifications.info(
        'Listo para mover',
        'Ve a la carpeta de destino y pulsa «Pegar aquí».'
      );
    }
  }

  async paste(): Promise<void> {

    const items = this.clipboard();

    if (!items) {
      return;
    }

    this.clipboard.set(null);

    await this.moveTo(items, this.root(), this.relative());
  }

  onDragStart(row: ArchiveRow, event: DragEvent): void {

    if (!this.selected().has(row.relative)) {
      this.selected.set(new Set([row.relative]));
      this.anchor = row.relative;
    }

    this.dragging = this.itemsOf(this.selectedRows());

    event.dataTransfer?.setData('text/plain', 'musex-archive');

    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
    }
  }

  onDragEnd(): void {

    this.dragging = [];
    this.dropTarget.set(null);
  }

  onDragOver(root: ArchiveRootId, relative: string, event: DragEvent): void {

    if (this.dragging.length === 0) {
      return;
    }

    event.preventDefault();

    this.dropTarget.set(`${root}:${relative}`);
  }

  onDragLeave(root: ArchiveRootId, relative: string): void {

    if (this.dropTarget() === `${root}:${relative}`) {
      this.dropTarget.set(null);
    }
  }

  // Las filas de carpeta aceptan lo que se arrastra; las de archivo
  // dejan pasar el evento a la lista (se suelta en la carpeta actual).

  onRowDragOver(row: ArchiveRow, event: DragEvent): void {

    if (row.kind === 'folder' && !this.selected().has(row.relative)) {
      this.onDragOver(this.root(), row.relative, event);
    }
  }

  onRowDragLeave(row: ArchiveRow): void {

    if (row.kind === 'folder') {
      this.onDragLeave(this.root(), row.relative);
    }
  }

  async onRowDrop(row: ArchiveRow, event: DragEvent): Promise<void> {

    if (row.kind === 'folder' && !this.selected().has(row.relative)) {
      await this.onDrop(this.root(), row.relative, event);
    }
  }

  isRenaming(row: ArchiveRow): boolean {

    const edit = this.editing();

    return edit?.mode === 'rename' && edit.relative === row.relative;
  }

  isDropTarget(root: ArchiveRootId, relative: string): boolean {
    return this.dropTarget() === `${root}:${relative}`;
  }

  async onDrop(
    root: ArchiveRootId,
    relative: string,
    event: DragEvent
  ): Promise<void> {

    event.preventDefault();
    event.stopPropagation();

    const items = this.dragging;

    this.onDragEnd();

    if (items.length > 0) {
      await this.moveTo(items, root, relative);
    }
  }

  private async moveTo(
    items: ArchiveItem[],
    root: ArchiveRootId,
    relative: string
  ): Promise<void> {

    if (this.busy()) {
      return;
    }

    this.busy.set(true);

    try {

      const report = await this.service.move(items, root, relative);

      await this.afterReport(report, 'Se movió');

    } catch (error) {

      this.notifications.error(this.messageOf(error));

    } finally {

      this.busy.set(false);
    }
  }

  // ===========================================================
  // ELIMINAR
  // ===========================================================

  async remove(): Promise<void> {

    const rows = this.selectedRows();

    if (rows.length === 0 || this.busy()) {
      return;
    }

    const folders = rows.filter(row => row.kind === 'folder').length;

    const confirmed = await this.confirmDialog.request({
      title: rows.length === 1 ? 'Eliminar elemento' : `Eliminar ${rows.length} elementos`,
      message:
        'Se eliminarán de forma permanente del disco, no van a la papelera.',
      warning: folders > 0
        ? 'Las carpetas se eliminan con todo su contenido.'
        : undefined,
      itemList: rows.slice(0, 8).map(row => row.name),
      confirmLabel: 'Eliminar',
      danger: true
    });

    if (!confirmed) {
      return;
    }

    this.busy.set(true);

    try {

      const report = await this.service.delete(this.itemsOf(rows));

      await this.afterReport(report, 'Se eliminó');

    } catch (error) {

      this.notifications.error(this.messageOf(error));

    } finally {

      this.busy.set(false);
    }
  }

  // ===========================================================
  // RESULTADO
  // ===========================================================

  private async afterReport(
    report: ArchiveReport,
    verb: string
  ): Promise<void> {

    if (report.processed > 0) {

      this.notifications.success(
        report.processed === 1
          ? `${verb} 1 elemento.`
          : `${verb} ${report.processed} elementos.`
      );
    }

    if (report.skipped.length > 0) {

      const first = report.skipped[0];

      this.notifications.warning(
        report.skipped.length === 1
          ? `${first.path}: ${first.reason}`
          : `${report.skipped.length} elementos no se pudieron procesar. ` +
            `Por ejemplo, «${first.path}»: ${first.reason}`
      );
    }

    const reloading = await this.service.finish(report);

    if (!reloading) {
      await this.refresh();
    }
  }

  // ===========================================================
  // TECLADO
  // ===========================================================

  onKey(event: KeyboardEvent): void {

    const target = event.target as HTMLElement;

    if (target.tagName === 'INPUT' || this.editing()) {
      return;
    }

    const control = event.ctrlKey || event.metaKey;

    if (event.key === 'Delete') {
      event.preventDefault();
      void this.remove();
    } else if (event.key === 'F2') {
      event.preventDefault();
      this.startRename();
    } else if (control && event.key.toLowerCase() === 'x') {
      event.preventDefault();
      this.cut();
    } else if (control && event.key.toLowerCase() === 'v') {
      event.preventDefault();
      void this.paste();
    } else if (control && event.key.toLowerCase() === 'a') {
      event.preventDefault();
      this.toggleAll();
    } else if (event.key === 'Backspace') {
      event.preventDefault();
      void this.goUp();
    }
  }

  // ===========================================================
  // ORDEN
  // ===========================================================

  sortBy(key: SortKey): void {

    if (this.sortKey() === key) {
      this.sortDesc.update(value => !value);
      return;
    }

    this.sortKey.set(key);
    this.sortDesc.set(false);
  }

  setFilter(event: Event): void {
    this.filter.set((event.target as HTMLInputElement).value);
  }

  // ===========================================================
  // FORMATO
  // ===========================================================

  formatBytes(bytes: number): string {

    if (bytes <= 0) {
      return '—';
    }

    const units = ['B', 'KB', 'MB', 'GB', 'TB'];

    let value = bytes;
    let unit = 0;

    while (value >= 1024 && unit < units.length - 1) {
      value /= 1024;
      unit++;
    }

    return `${value.toFixed(value >= 100 || unit === 0 ? 0 : 1)} ${units[unit]}`;
  }

  formatDate(milliseconds: number): string {

    return milliseconds > 0
      ? new Date(milliseconds).toLocaleDateString('es', {
          day: '2-digit',
          month: 'short',
          year: 'numeric'
        })
      : '—';
  }

  countLabel(folder: ArchiveFolder): string {

    const parts: string[] = [];

    if (folder.folders > 0) {
      parts.push(folder.folders === 1 ? '1 carpeta' : `${folder.folders} carpetas`);
    }

    if (folder.files > 0) {
      parts.push(folder.files === 1 ? '1 archivo' : `${folder.files} archivos`);
    }

    return parts.length > 0 ? parts.join(' · ') : 'Vacía';
  }

  private messageOf(error: unknown): string {

    if (typeof error === 'string') {
      return error;
    }

    return error instanceof Error ? error.message : 'Error desconocido.';
  }
}

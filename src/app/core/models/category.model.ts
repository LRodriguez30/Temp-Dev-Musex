/**
 * Tipo de categoría: se agrupa la biblioteca por artista o por álbum.
 */
export type CategoryKind = 'artist' | 'album';

/**
 * Grupo de canciones (un artista o un álbum) derivado de la biblioteca.
 */
export interface Category {

  /** `${kind}:${slug}` */
  id: string;

  kind: CategoryKind;

  /** Identificador legible y único usado en la ruta. */
  slug: string;

  name: string;

  /** Artista principal (solo para álbumes). */
  artist?: string;

  trackIds: string[];

  count: number;

  /** Duración total en segundos. */
  duration: number;

  /** Hasta cuatro portadas distintas de sus canciones. */
  covers: string[];
}

/**
 * Imagen elegida para una categoría.
 */
export interface CategoryImage {

  /** Ruta física del archivo (carpeta de portadas de Musex). */
  path: string;

  source: 'auto' | 'url' | 'upload';

  /** Marca de tiempo; evita que el navegador muestre una imagen vieja. */
  updatedAt: number;
}

/**
 * Cambio propuesto por Sense para una canción.
 */
export interface CategoryProposal {

  trackId: string;

  current: {
    title: string;
    artist: string;
    album: string;
  };

  next: {
    title: string;
    artist: string;
    album: string;
  };

  /** 0 a 1. */
  confidence: number;

  /** Si se aplicará al pulsar "Aplicar". */
  selected: boolean;
}

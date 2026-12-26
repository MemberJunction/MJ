import type {
  CardDisplayField,
  CardTemplate,
  DisplayFieldValue,
  DisplayRecord,
} from '@memberjunction/display-core';

/** Selection mode supported by {@link MJCardGalleryComponent}. */
export type CardGallerySelectionMode = 'none' | 'single' | 'multiple';

/** Precomputed display field view-model for a single card. */
export interface CardGalleryFieldVM {
  Field: CardDisplayField;
  FormattedValue: string;
  RawValue: DisplayFieldValue;
}

/** Precomputed view-model for one rendered card inside {@link MJCardGalleryComponent}. */
export interface CardGalleryItemVM {
  Key: string;
  Record: DisplayRecord;
  Title: string;
  Subtitle: string;
  Description: string;
  Badge: string;
  Initials: string;
  AvatarColor: string;
  ThumbnailUrl: string | null;
  MetricFormatted: string;
  Fields: CardGalleryFieldVM[];
  Selected: boolean;
  FlatIndex: number;
}

/** Precomputed grouped section of cards. */
export interface CardGalleryGroupVM {
  Key: string;
  Label: string;
  Items: CardGalleryItemVM[];
}

/** Template context handed to custom `CardHeaderTemplate`, `CardBodyTemplate`, `CardBadgeTemplate`, and `CardFooterTemplate` slots. */
export interface CardGalleryTemplateContext {
  $implicit: DisplayRecord;
  Record: DisplayRecord;
  Item: CardGalleryItemVM;
  Template: CardTemplate | null;
  Key: string;
  Selected: boolean;
  Select: (additive?: boolean) => void;
  Open: () => void;
}

/** Serializable state snapshot for {@link MJCardGalleryComponent}. */
export interface CardGalleryState {
  SelectedKeys: string[];
  SearchText: string;
  FocusedKey: string | null;
}

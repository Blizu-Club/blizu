export const maxListingPhotos = 12;
export const maxListingPhotoBytes = 5 * 1024 * 1024;
export const maxListingTitleLength = 120;

export function resolveListingTitle(title: string, description: string) {
  if (title.trim()) return title.trim();
  const text = description.trim().replace(/\s+/gu, " ");
  if (text.length <= maxListingTitleLength) return text;

  const prefix = text.slice(0, maxListingTitleLength - 1).replace(/[\uD800-\uDBFF]$/u, "");
  const lastSpace = prefix.lastIndexOf(" ");
  return `${lastSpace > maxListingTitleLength / 2 ? prefix.slice(0, lastSpace) : prefix}…`;
}

export type ListingEditFields = {
  title: string;
  description: string;
  category: string;
  city: string;
  serviceAreaType: "selected" | "coast" | "country" | "online";
  serviceCities: string[];
  price: number | null;
  negotiablePrice: boolean;
  exchange: boolean;
  unit: string;
  telegram: string;
  viber: string;
};

export type ListingEditorData = ListingEditFields & {
  id: string;
  revision: number;
  photos: string[];
  imported: boolean;
};

export type ListingPhotoSelection = { keep: string } | { upload: number };

export type ListingUpdate = ListingEditFields & {
  revision: number;
  photos: ListingPhotoSelection[];
};

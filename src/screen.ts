export const phones = {
  iphone: { name: 'iPhone', width: 393, height: 852, dpr: 3 },
  android: { name: 'Android', width: 412, height: 924, dpr: 2.625 },
} as const;

export type PhonePreset = keyof typeof phones;

export function isPhonePreset(value: unknown): value is PhonePreset {
  return value === 'iphone' || value === 'android';
}

export function viewportLabel(width?: number, phone?: PhonePreset): string | undefined {
  if (width === undefined || !Number.isInteger(width) || width <= 0) return;
  const type = width < 600 ? 'Phone' : width < 1024 ? 'Tablet' : 'Desktop';
  return `${type} · ${width} px${isPhonePreset(phone) ? ` · ${phones[phone].name}` : ''}`;
}

export interface PhoneViewState {
  active?: PhonePreset;
  preset: PhonePreset;
  enlarge?: boolean;
}

export type PhoneViewResponse = PhoneViewState & { error?: string; closeOverlay?: boolean };

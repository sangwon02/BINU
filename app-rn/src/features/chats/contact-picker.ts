import * as Contacts from 'expo-contacts/legacy';

/**
 * System contact picker for the "연락처" attach action (#17). Wraps
 * `expo-contacts` permission + native picker, returning just the name + first
 * phone number the contact-card message needs. Ported from the Kotlin
 * `Phone.CONTENT_URI` picker; the caller builds the `[[BINU_CONTACT]]` body.
 */
export interface PickedContact {
  name: string;
  phone: string | null;
}

export async function pickContact(): Promise<PickedContact | null> {
  const permission = await Contacts.requestPermissionsAsync();
  if (permission.status !== 'granted') return null;

  const contact = await Contacts.presentContactPickerAsync();
  if (!contact) return null;

  const name = contact.name ?? '이름 없음';
  const phone = contact.phoneNumbers?.find((p) => p.number)?.number ?? null;
  return { name, phone };
}

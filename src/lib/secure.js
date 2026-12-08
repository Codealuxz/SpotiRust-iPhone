import { SecureStorage } from '@aparajita/capacitor-secure-storage';

export async function readSecret(key) {
  return SecureStorage.get(key);
}

export async function writeSecret(key, value) {
  await SecureStorage.set(key, value);
}

export async function forgetSecret(key) {
  await SecureStorage.remove(key);
}

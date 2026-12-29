import { PermissionsAndroid, Platform } from 'react-native';

/**
 * Runtime BLE permissions for the module scan. Android 12+ (API 31) needs
 * BLUETOOTH_SCAN + BLUETOOTH_CONNECT; Android 6–11 gates scanning behind
 * ACCESS_FINE_LOCATION instead. iOS prompts by itself on first BleManager use
 * (the ble-plx plugin injects NSBluetoothAlwaysUsageDescription).
 *
 * Returns true when scanning is allowed to proceed.
 */
export async function ensureBlePermissions(): Promise<boolean> {
  if (Platform.OS !== 'android') return true;
  const api =
    typeof Platform.Version === 'number' ? Platform.Version : parseInt(Platform.Version, 10);
  try {
    if (api >= 31) {
      const result = await PermissionsAndroid.requestMultiple([
        PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN,
        PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT,
      ]);
      return (
        result[PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN] ===
          PermissionsAndroid.RESULTS.GRANTED &&
        result[PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT] ===
          PermissionsAndroid.RESULTS.GRANTED
      );
    }
    const location = await PermissionsAndroid.request(
      PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
    );
    return location === PermissionsAndroid.RESULTS.GRANTED;
  } catch {
    return false;
  }
}

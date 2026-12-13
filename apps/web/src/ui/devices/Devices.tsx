import { MyDevices } from './MyDevices.js';
import { NearbyDevices } from './NearbyDevices.js';

/*
 * The device grid under the clipboards (the mockup's `.devgrid`): "On this
 * network" and "My devices", outside any clipboard.
 */
export function Devices() {
  return (
    <div className="devgrid">
      <NearbyDevices />
      <MyDevices />
    </div>
  );
}

import { useEffect, useState } from 'react';
import { Icon, useApi } from '../ui.jsx';

// The device the self-service actions apply to. Defaults to the device the user is on
// right now (the API marks it `current`), else their first Windows device. Picking a
// different device shows a warning, because actions then run on that other device.
export function useDevicePicker() {
  const q = useApi('/devices');
  const [id, setId] = useState(null);
  const devices = q.data || [];
  const here = devices.find((d) => d.current) || null;
  useEffect(() => {
    if (!id && devices.length) setId((here || devices.find((d) => /windows/i.test(d.os)) || devices[0]).id);
  }, [devices, id]); // eslint-disable-line
  const device = devices.find((d) => d.id === id) || null;
  const picker =
    devices.length > 1 ? (
      <label className="device-pick">
        Device
        <select value={id || ''} onChange={(e) => setId(e.target.value)}>
          {devices.map((d) => <option key={d.id} value={d.id}>{d.name}{d.current ? ' (this device)' : ''} · {d.model}</option>)}
        </select>
      </label>
    ) : null;
  const notice = device && here && device.id !== here.id ? (
    <div className="notice device-warn" role="status">
      <Icon name="alert" />
      <p>You're using <b>{here.name}</b>, but <b>{device.name}</b> is selected. Anything you run here happens on {device.name}, so it must be switched on and connected, and any prompt will appear on its screen, not this one.</p>
      <button className="btn ghost sm" onClick={() => setId(here.id)}>Switch to {here.name}</button>
    </div>
  ) : null;
  return { q, device, picker, notice, here };
}

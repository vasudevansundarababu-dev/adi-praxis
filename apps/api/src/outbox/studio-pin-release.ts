import { createHmac } from 'node:crypto';
import type { Config } from '../config';
import type { EventHandler } from './handlers';

export function studioPinRelease(config: Config, clearance = false): EventHandler {
  return {
    name: clearance ? 'studio.version-clearance' : 'studio.project-pin-release',
    event: clearance ? 'template.studio_version_clearance' : 'project.studio_pins_released',
    async run(event) {
      const { STUDIO_API_URL: url, STUDIO_PIN_RELEASE_SECRET: secret, STUDIO_INBOX_KEY: token } = config;
      if (!url || !secret || !token) throw new Error('Studio pin release delivery is not configured.');
      const body = JSON.stringify(event.payload);
      const timestamp = String(Math.floor(Date.now() / 1000));
      const path = clearance ? 'version-clearance' : 'pins-released';
      const response = await fetch(`${url.replace(/\/$/, '')}/api/v1/registry/${path}/authoring`, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': event.id,
          'X-ADI-Timestamp': timestamp,
          'X-ADI-Signature': createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex'),
        },
        body,
      });
      if (!response.ok) throw new Error(`Studio refused ${path} (HTTP ${response.status}).`);
    },
  };
}

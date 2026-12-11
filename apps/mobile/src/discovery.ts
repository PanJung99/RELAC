import { useEffect, useRef, useState } from 'react';
import { PermissionsAndroid, Platform } from 'react-native';
import * as Discovery from '@inthepocket/react-native-service-discovery';
import type { ServerInstance } from '@relac/contracts';

export interface DiscoveredServer extends ServerInstance {
  baseURL: string;
}

export function serviceAddresses(service: Pick<Discovery.Service, 'addresses' | 'port'>): string[] {
  if (!Number.isInteger(service.port) || service.port < 1 || service.port > 65535) return [];
  return [...new Set(service.addresses)]
    .filter(address => /^\d{1,3}(\.\d{1,3}){3}$/.test(address) &&
      address.split('.').every(part => Number(part) <= 255) &&
      !address.startsWith('127.') && address !== '0.0.0.0')
    .map(address => `http://${address}:${service.port}`);
}

async function probe(service: Discovery.Service, signal: AbortSignal): Promise<DiscoveredServer | undefined> {
  if (service.txt.application !== 'relac' || service.txt.protocol !== '1') return;
  const found = await Promise.all(serviceAddresses(service).map(async baseURL => {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) cancel();
    const timeout = setTimeout(cancel, 2500);
    try {
      const response = await fetch(`${baseURL}/api/instance`, { signal: controller.signal });
      if (!response.ok) return;
      const instance = await response.json() as ServerInstance;
      if (instance.application !== 'relac' || instance.protocolVersion !== 1 ||
          instance.instanceId !== service.txt.instance || typeof instance.name !== 'string') return;
      return { ...instance, baseURL };
    } catch {
      return;
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener('abort', cancel);
    }
  }));
  return found.find(server => server !== undefined);
}

export function useServerDiscovery(connect: (server: DiscoveredServer) => void) {
  const [attempt, setAttempt] = useState(0);
  const [servers, setServers] = useState<DiscoveredServer[]>([]);
  const [searching, setSearching] = useState(true);
  const [error, setError] = useState('');
  const connectRef = useRef(connect);
  connectRef.current = connect;

  useEffect(() => {
    const abort = new AbortController();
    const found = new Map<string, DiscoveredServer>();
    const resolving = new Set<string>();
    const lost = new Set<string>();
    const subscriptions: Discovery.Subscription[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    let active = true;
    setServers([]);
    setSearching(true);
    setError('');

    void (async () => {
      try {
        if (Platform.OS === 'android' && Number(Platform.Version) >= 37) {
          const permission = 'android.permission.ACCESS_LOCAL_NETWORK' as Parameters<typeof PermissionsAndroid.request>[0];
          if (await PermissionsAndroid.request(permission) !== PermissionsAndroid.RESULTS.GRANTED)
            throw new Error('请在系统设置中允许 RELAC 访问本地网络，再重新搜索。');
        }
        await Discovery.stopSearch('relac');
        if (!active) return;
        subscriptions.push(Discovery.addEventListener('serviceFound', service => {
          const key = `${service.name}.${service.domain}`;
          lost.delete(key);
          if (!active || resolving.has(key)) return;
          resolving.add(key);
          void probe(service, abort.signal).then(server => {
            if (!active || lost.has(key) || !server) return;
            found.set(key, server);
            setServers([...new Map([...found.values()].map(item => [item.instanceId, item])).values()]);
          }).finally(() => resolving.delete(key));
        }));
        subscriptions.push(Discovery.addEventListener('serviceLost', service => {
          const key = `${service.name}.${service.domain}`;
          lost.add(key);
          found.delete(key);
          if (active) setServers([...new Map([...found.values()].map(item => [item.instanceId, item])).values()]);
        }));
        await Discovery.startSearch('relac');
        if (!active) { await Discovery.stopSearch('relac'); return; }
        timer = setTimeout(() => {
          if (!active) return;
          active = false;
          abort.abort();
          subscriptions.forEach(subscription => subscription.remove());
          void Discovery.stopSearch('relac').catch(() => {});
          setSearching(false);
          const available = [...new Map([...found.values()].map(item => [item.instanceId, item])).values()];
          if (available.length === 1) connectRef.current(available[0]);
        }, 6000);
      } catch (error) {
        if (active) {
          setSearching(false);
          setError(error instanceof Error ? error.message : '无法搜索局域网服务');
        }
      }
    })();
    return () => {
      active = false;
      clearTimeout(timer);
      abort.abort();
      subscriptions.forEach(subscription => subscription.remove());
      void Discovery.stopSearch('relac').catch(() => {});
    };
  }, [attempt]);

  return { servers, searching, error, retry: () => setAttempt(value => value + 1) };
}

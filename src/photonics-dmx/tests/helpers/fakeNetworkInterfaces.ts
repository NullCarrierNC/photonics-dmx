import type { NetworkInterfaceInfo } from 'os'

/**
 * A stand-in for `os.networkInterfaces()`: loopback, and en0 carrying one IPv6 and one IPv4
 * address. Suites that pick an sACN interface stub `os.networkInterfaces` with it.
 */
export function fakeNetworkInterfaces(): NodeJS.Dict<NetworkInterfaceInfo[]> {
  return {
    lo0: [
      {
        address: '127.0.0.1',
        netmask: '255.0.0.0',
        family: 'IPv4',
        mac: '00:00:00:00:00:00',
        internal: true,
        cidr: '127.0.0.1/8',
      },
    ],
    en0: [
      {
        address: 'fe80::1',
        netmask: 'ffff:ffff:ffff:ffff::',
        family: 'IPv6',
        mac: '00:00:00:00:00:01',
        internal: false,
        cidr: 'fe80::1/64',
        scopeid: 4,
      },
      {
        address: '10.0.0.5',
        netmask: '255.255.255.0',
        family: 'IPv4',
        mac: '00:00:00:00:00:01',
        internal: false,
        cidr: '10.0.0.5/24',
      },
    ],
  }
}

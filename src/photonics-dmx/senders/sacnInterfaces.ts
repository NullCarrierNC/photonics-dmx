/**
 * The network interfaces sACN can send from. A chosen interface is held as one of its IPv4
 * addresses, which is what the sACN library binds its multicast output to, or as the name an
 * Alpha 7 file stored until that name resolves.
 */
import * as os from 'os'

type InterfaceTable = NodeJS.Dict<os.NetworkInterfaceInfo[]>

/** One interface address the sACN settings offer, labelled with the interface it belongs to. */
export interface SacnInterfaceChoice {
  name: string
  address: string
}

/** Every external IPv4 address on this machine, with the name of the interface that carries it. */
export function listSacnInterfaceChoices(
  interfaces: InterfaceTable = os.networkInterfaces(),
): SacnInterfaceChoice[] {
  const choices: SacnInterfaceChoice[] = []
  for (const [name, entries] of Object.entries(interfaces)) {
    for (const entry of entries ?? []) {
      if (entry.family === 'IPv4' && !entry.internal) {
        choices.push({ name, address: entry.address })
      }
    }
  }
  return choices
}

/** Whether an interface on this machine carries `address` as an IPv4 address. */
export function isLocalIPv4Address(
  address: string,
  interfaces: InterfaceTable = os.networkInterfaces(),
): boolean {
  return Object.values(interfaces).some((entries) =>
    (entries ?? []).some((entry) => entry.family === 'IPv4' && entry.address === address),
  )
}

/**
 * The IPv4 address for an interface named by `value`, or carrying `value` as an address of any
 * family. An external address comes first. Undefined when no interface matches, or the one that
 * does has no IPv4 address.
 */
export function ipv4AddressForInterface(
  value: string,
  interfaces: InterfaceTable = os.networkInterfaces(),
): string | undefined {
  const entries =
    (Object.hasOwn(interfaces, value) ? interfaces[value] : undefined) ??
    Object.values(interfaces).find((list) => (list ?? []).some((e) => e.address === value))
  const ipv4 = (entries ?? []).filter((entry) => entry.family === 'IPv4')
  return (ipv4.find((entry) => !entry.internal) ?? ipv4[0])?.address
}

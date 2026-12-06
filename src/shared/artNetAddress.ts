/**
 * The Art-Net address and port ranges dmxnet sends on. The settings card, the enable payload and
 * the stored block all hold to these. Subnet and universe together make the port address's low
 * byte, and net its high byte.
 */
export const ART_NET_BOUNDS = {
  net: { min: 0, max: 127 },
  subnet: { min: 0, max: 15 },
  universe: { min: 0, max: 15 },
  port: { min: 1, max: 65535 },
} as const

export type ArtNetBoundedField = keyof typeof ART_NET_BOUNDS

/** The highest 15-bit Port-Address: Net in its top 7 bits, then Subnet and Universe in 4 each. */
export const ART_NET_PORT_ADDRESS_MAX = 32767

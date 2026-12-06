import { FaRegLightbulb } from 'react-icons/fa'
import { GiLightningFrequency } from 'react-icons/gi'
import { FixtureTypes, type DmxFixture } from '../../../photonics-dmx/types'

/**
 * Props for the LightIcon component
 */
interface LightIconProps {
  /** The fixture type that determines which icon to display */
  type: DmxFixture
  /** Shows the light as a strobe whatever its type, as for a light in the dedicated strobe row. */
  asStrobe?: boolean
}

/**
 * Component that displays an appropriate icon based on the fixture type: a lightbulb for the
 * colour fixtures and lightning for a strobe.
 *
 * @param props - Component props
 * @returns A React component rendering the appropriate icon
 */
export const LightIcon = ({ type, asStrobe = false }: LightIconProps): JSX.Element => {
  const className = 'text-gray-600 dark:text-gray-300'
  if (asStrobe || type.fixture === FixtureTypes.STROBE) {
    return <GiLightningFrequency size={40} className={className} role="img" aria-label="Strobe" />
  }
  return <FaRegLightbulb size={40} className={className} role="img" aria-label="Light" />
}

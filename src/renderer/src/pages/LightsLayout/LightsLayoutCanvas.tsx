/**
 * The layout canvas: the rows of lights, the shared-channel, accessory-channel, missing-address,
 * outside-universe and template-master warnings above them, and the overlay that follows a light
 * while it is dragged.
 */
import React, { useMemo } from 'react'
import { DndContext, DragOverlay, closestCenter } from '@dnd-kit/core'
import LightChannelAssignmentSection from './LightChannelAssignmentSection'
import {
  addressFieldName,
  isTwoRowPrimaryLayout,
  lightsOfTemplatesWithoutMaster,
  lightsOutsideUniverse,
} from './lightsLayoutHelpers'
import type { LightsLayoutDrag } from './useLightsLayoutDrag'
import { RigAccessoryConflictList } from '../../components/accessories/AccessoryConflictList'
import type { AccessoryConflict } from '../../components/accessories/accessoryChannelConflicts'
import { anchorChannel, ConfigStrobeType, isCustomFixture } from '../../../../photonics-dmx/types'
import type {
  DmxFixture,
  DmxLight,
  LightingConfiguration,
  SavedFixture,
} from '../../../../photonics-dmx/types'

interface LightsLayoutCanvasProps {
  drag: LightsLayoutDrag
  /** Channel numbers claimed by more than one light, which the rig warns about. */
  sharedRigChannels: number[]
  /** The DMX accessories on this rig's channels. */
  accessoryConflicts: readonly AccessoryConflict[]
  rigName: string
  selectedLayout: string
  selectedStrobe: ConfigStrobeType
  allPrimaryLights: DmxLight[]
  currentLightingConfig: LightingConfiguration
  myFixtures: SavedFixture[]
  /** Every light template, including the ones a rig cannot use yet. */
  fixtureLibrary: DmxFixture[]
  activeRigId: string | null
  highlightedLight: number | null
  onLightClick: (position: number) => void
  onLightChange: (light: DmxLight) => void
}

/** "2 and 4", "2, 3 and 4". */
function joinPositions(positions: number[]): string {
  return `${positions.slice(0, -1).join(', ')} and ${positions[positions.length - 1]}`
}

const LightsLayoutCanvas: React.FC<LightsLayoutCanvasProps> = ({
  drag: {
    sensors,
    dropAnimation,
    activeDragLight,
    onDragStart,
    onDragOver,
    onDragEnd,
    onDragCancel,
  },
  sharedRigChannels,
  accessoryConflicts,
  rigName,
  selectedLayout,
  selectedStrobe,
  allPrimaryLights,
  currentLightingConfig,
  myFixtures,
  fixtureLibrary,
  activeRigId,
  highlightedLight,
  onLightClick: handleLightClick,
  onLightChange: handleLightChange,
}) => {
  // Sorted by global position so the grid order stays stable after a swap.
  const frontLights = useMemo(
    () =>
      allPrimaryLights.filter((l) => l.group === 'front').sort((a, b) => a.position - b.position),
    [allPrimaryLights],
  )
  const backLights = useMemo(
    () =>
      allPrimaryLights.filter((l) => l.group === 'back').sort((a, b) => a.position - b.position),
    [allPrimaryLights],
  )

  // A light with no address derives every channel as 0, so it outputs nothing.
  const unaddressed = useMemo(
    () =>
      allPrimaryLights
        .filter((l) => anchorChannel(l) === 0)
        .sort((a, b) => a.position - b.position),
    [allPrimaryLights],
  )
  const unaddressedPositions = unaddressed.map((l) => l.position)

  const withoutTemplateMaster = useMemo(
    () => lightsOfTemplatesWithoutMaster(allPrimaryLights, fixtureLibrary),
    [allPrimaryLights, fixtureLibrary],
  )

  const outside = useMemo(
    () => lightsOutsideUniverse(allPrimaryLights, fixtureLibrary),
    [allPrimaryLights, fixtureLibrary],
  )
  const outsideUniverse = outside.map((l) => l.position)

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragEnd={onDragEnd}
      onDragCancel={onDragCancel}>
      <div className="mt-8 space-y-8">
        {sharedRigChannels.length > 0 && (
          <div
            role="status"
            className="rounded-sm border border-amber-500 bg-amber-50 dark:bg-amber-950/40 px-3 py-2 text-sm text-amber-800 dark:text-amber-300">
            {sharedRigChannels.length === 1
              ? `DMX channel ${sharedRigChannels[0]} is used by more than one light in this rig.`
              : `DMX channels ${sharedRigChannels.join(', ')} are each used by more than one light in this rig.`}{' '}
            This will cause a conflict between the lights and incorrect lighting output.
          </div>
        )}
        <RigAccessoryConflictList conflicts={accessoryConflicts} />
        {unaddressedPositions.length > 0 && (
          <div
            role="status"
            className="rounded-sm border border-amber-500 bg-amber-50 dark:bg-amber-950/40 px-3 py-2 text-sm text-amber-800 dark:text-amber-300">
            {unaddressedPositions.length === 1
              ? `The light at position ${unaddressedPositions[0]} has no DMX address and stays dark. Set its ${addressFieldName(unaddressed)} to use it.`
              : `The lights at positions ${joinPositions(unaddressedPositions)} have no DMX address and stay dark. Set each one's ${addressFieldName(unaddressed)} to use them.`}
          </div>
        )}
        {outsideUniverse.length > 0 && (
          <div
            role="status"
            className="rounded-sm border border-amber-500 bg-amber-50 dark:bg-amber-950/40 px-3 py-2 text-sm text-amber-800 dark:text-amber-300">
            {outsideUniverse.length === 1
              ? `The light at position ${outsideUniverse[0]} does not fit in DMX channels 1 to 512 at its address, so some of its channels are not driven. Move its ${addressFieldName(outside)} to use them.`
              : `The lights at positions ${joinPositions(outsideUniverse)} do not fit in DMX channels 1 to 512 at their addresses, so some of their channels are not driven. Move each one's ${addressFieldName(outside)} to use them.`}
          </div>
        )}
        {withoutTemplateMaster.map(({ templateId, name, positions }) => {
          const template = fixtureLibrary.find((t) => t.id === templateId)
          const missing =
            template && isCustomFixture(template) ? 'a first channel' : 'a Master Dimmer channel'
          return (
            <div
              key={templateId}
              role="status"
              className="rounded-sm border border-amber-500 bg-amber-50 dark:bg-amber-950/40 px-3 py-2 text-sm text-amber-800 dark:text-amber-300">
              {positions.length === 1
                ? `The light at position ${positions[0]} stays dark until ${name} has ${missing} in Light Templates.`
                : `The lights at positions ${joinPositions(positions)} stay dark until ${name} has ${missing} in Light Templates.`}
            </div>
          )
        })}
        <LightChannelAssignmentSection
          title={
            selectedLayout === 'stacked'
              ? rigName
                ? `${rigName} - Top Lights`
                : 'Top Lights'
              : rigName
                ? `${rigName} - Front Lights`
                : 'Front Lights'
          }
          lights={frontLights}
          myLights={myFixtures}
          rigId={activeRigId}
          lightingConfig={currentLightingConfig}
          onLightChange={handleLightChange}
          highlightedLight={highlightedLight}
          onLightClick={handleLightClick}
          lightLabel={(light, index) =>
            selectedLayout === 'stacked'
              ? `Top ${index + 1} (Position ${light.position})`
              : `Front ${index + 1} (Position ${light.position})`
          }
          isStacked={selectedLayout === 'stacked'}
          sectionGroup="front"
        />

        {isTwoRowPrimaryLayout(selectedLayout) && backLights.length > 0 && (
          <LightChannelAssignmentSection
            title={
              selectedLayout === 'stacked'
                ? rigName
                  ? `${rigName} - Bottom Lights`
                  : 'Bottom Lights'
                : rigName
                  ? `${rigName} - Back Lights`
                  : 'Back Lights'
            }
            lights={backLights}
            myLights={myFixtures}
            rigId={activeRigId}
            lightingConfig={currentLightingConfig}
            onLightChange={handleLightChange}
            highlightedLight={highlightedLight}
            onLightClick={handleLightClick}
            lightLabel={(light, index) =>
              selectedLayout === 'stacked'
                ? `Bottom ${index + 1} (Position ${light.position})`
                : `Back ${index + 1} (Position ${light.position})`
            }
            isStacked={selectedLayout === 'stacked'}
            sectionGroup="back"
          />
        )}

        {selectedStrobe === ConfigStrobeType.Dedicated &&
          allPrimaryLights.filter((l) => l.group === 'strobe').length > 0 && (
            <LightChannelAssignmentSection
              title="Dedicated Strobe Lights"
              lights={allPrimaryLights.filter((l) => l.group === 'strobe')}
              myLights={myFixtures}
              rigId={activeRigId}
              lightingConfig={currentLightingConfig}
              onLightChange={handleLightChange}
              highlightedLight={highlightedLight}
              onLightClick={handleLightClick}
              lightLabel={(light) => `Dedicated Strobe (Position ${light.position})`}
              isStacked={selectedLayout === 'stacked'}
            />
          )}
      </div>
      <DragOverlay dropAnimation={dropAnimation}>
        {activeDragLight ? (
          <div className="max-w-[440px] rounded-lg shadow-2xl border-2 border-blue-500 bg-gray-300 dark:bg-[#303548] p-4 pointer-events-none">
            <div className="text-center font-semibold text-gray-800 dark:text-gray-200">
              {activeDragLight.label} (Position {activeDragLight.position})
            </div>
          </div>
        ) : null}
      </DragOverlay>
    </DndContext>
  )
}

export default LightsLayoutCanvas

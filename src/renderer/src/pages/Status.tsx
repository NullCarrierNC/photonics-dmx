import DmxSettingsAccordion from '@renderer/components/PhotonicsInputOutputToggles'

const Status = () => {
  return (
    <div className="p-6">
      <h1 className="text-2xl font-bold mb-4 text-gray-800 dark:text-gray-200">Status</h1>

      <DmxSettingsAccordion startOpen={true} />

      <hr className="mb-4 border-gray-200 dark:border-gray-600" />

      <div className="flex flex-col">
        <h2 className="text-xl font-bold mb-4 text-gray-800 dark:text-gray-200">DMX Output</h2>
        <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
          sACN output is available by default. You can enable other output methods in
          <em> Preferences</em>.
        </p>
        <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
          You will need to configure your lights in <em>DMX Setup</em> before they will be available
          for use. Once they're setup, you can confirm they're working as expected with the{' '}
          <em>DMX Console</em> available under DMX Setup.
        </p>
      </div>

      <hr className="mt-4 mb-4 border-gray-200 dark:border-gray-600" />

      <div className="flex flex-col">
        <h2 className="text-xl font-bold mb-4 text-gray-800 dark:text-gray-200">Advanced Mode</h2>
        <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
          Looking for features like audio support, moving heads, or the Cue Editor?{' '}
          <em>Enable Advanced Mode</em>
          &nbsp;in Preferences &gt; Advanced.
        </p>
      </div>

      <hr className="mt-4 mb-4 border-gray-200 dark:border-gray-600" />

      <div className="flex flex-col">
        <h2 className="text-xl font-bold mb-4 text-gray-800 dark:text-gray-200">Getting Help</h2>
        <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
          For a how-to guide on setting up your lights in Photonics, please visit the{' '}
          <a
            href="https://photonics.rocks/docs/photonics-quick-start-guide/"
            className="text-blue-600 dark:text-blue-500 hover:underline"
            target="_blank">
            Quickstart Guide
          </a>
          .
        </p>
        <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
          For more details about how Photonics works, how many lights you need, and how things
          differ between YARG and RB3E, please visit the{' '}
          <a
            href="https://photonics.rocks/docs/table-of-contents/"
            className="text-blue-600 dark:text-blue-500 hover:underline"
            target="_blank">
            Documentation
          </a>
          .
        </p>
        <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
          Still having trouble? Looking for hardware recommendations? Just want to chat? Visit our{' '}
          <a
            href="https://discord.com/invite/2Vyqc2hYcK"
            className="text-blue-600 dark:text-blue-500 hover:underline"
            target="_blank">
            Discord Server
          </a>
          !
        </p>
      </div>

      <hr className="mt-8 mb-8 border-gray-200 dark:border-gray-600" />
    </div>
  )
}

export default Status

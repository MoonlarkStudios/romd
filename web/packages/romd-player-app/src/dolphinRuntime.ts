import pin from '../../../tools/emulatorjs/pin.json';

// The lab plugin provides a different module only on the development server.
export const dolphinRuntime = {
  lab: false,
  path: `/dolphin/${pin.dolphin.version}/`,
  presentation: {},
};

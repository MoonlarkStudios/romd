import { IconDeviceGamepad2, IconSparkles } from '@tabler/icons-react';
import { datFileDrop, validateRom } from '../../components/FileDrop/catalogFiles';
import { FileDrop } from '../../components/FileDrop/FileDrop';

export type UploadMode = 'auto' | 'rom' | 'dat';

interface UploadDropZoneProps {
  mode: UploadMode;
  onDrop: (files: File[]) => void;
  loading?: boolean;
}

const modes = {
  auto: {
    icon: IconSparkles,
    label: 'Upload a file',
    title: 'Drop a file here',
    detail: 'ROM, archive or DAT catalog',
  },
  rom: {
    icon: IconDeviceGamepad2,
    label: 'Upload a game file',
    title: 'Drop a game file here',
    detail: 'ROM, archive or disc image',
    validator: validateRom,
  },
  dat: datFileDrop,
};

export function UploadDropZone({ mode, ...props }: UploadDropZoneProps) {
  return (
    <FileDrop
      key={mode}
      single
      {...modes[mode]}
      {...props}
    />
  );
}

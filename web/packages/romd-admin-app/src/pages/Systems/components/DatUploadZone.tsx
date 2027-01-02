import { datFileDrop } from '../../../components/FileDrop/catalogFiles';
import { FileDrop } from '../../../components/FileDrop/FileDrop';

interface DatUploadZoneProps {
  onDrop: (files: File[]) => void;
  loading?: boolean;
  disabled?: boolean;
  compact?: boolean;
}

export function DatUploadZone(props: DatUploadZoneProps) {
  return (
    <FileDrop
      {...props}
      single
      testId="dat-upload-zone"
      {...datFileDrop}
    />
  );
}

import { IconDatabase } from '@tabler/icons-react';

function isDatCatalog(file: File) {
  return (
    /\.(dat|xml)$/i.test(file.name) || file.type === 'text/xml' || file.type === 'application/xml'
  );
}

function validateDatCatalog(file: File) {
  return isDatCatalog(file)
    ? null
    : {
        code: 'file-invalid-type',
        message: 'Choose a Logiqx .dat or .xml catalog.',
      };
}

export const datFileDrop = {
  icon: IconDatabase,
  label: 'Upload a DAT file',
  title: 'Drop a DAT file here',
  detail: 'Logiqx .dat or .xml',
  validator: validateDatCatalog,
};

export function validateRom(file: File) {
  return isDatCatalog(file)
    ? {
        code: 'file-invalid-type',
        message: 'Upload DAT and XML files in Catalog Definitions.',
      }
    : null;
}

import { Button, Group, Stack, Text } from '@mantine/core';
import { Dropzone, type DropzoneProps } from '@mantine/dropzone';
import { IconFiles, IconFolderPlus, IconUpload, IconX } from '@tabler/icons-react';
import { type DragEvent, type ReactNode, useId, useRef, useState } from 'react';
import { workspaceActionProps } from '../Workspace/workspaceActions';
import classes from './FileDrop.module.css';

type Props = Pick<DropzoneProps, 'loading' | 'disabled' | 'validator'> & {
  label: string;
  icon: typeof IconFiles;
  title: string;
  detail?: string;
  single?: boolean;
  compact?: boolean;
  testId?: string;
  pickerAccept?: string;
  onDrop: (files: File[]) => void;
  onBrowseFolder?: () => void;
  children?: ReactNode;
};

export function FileDrop({
  label,
  icon: Icon,
  title,
  detail,
  single,
  compact,
  testId,
  pickerAccept,
  disabled,
  loading,
  validator,
  onDrop,
  onBrowseFolder,
  children,
}: Props) {
  const open = useRef<(() => void) | null>(null);
  const description = useId();
  const [over, setOver] = useState(false);
  const [issue, setIssue] = useState<string>();
  const locked = disabled || loading;

  function guard(event: DragEvent) {
    // An in-app drag can include a file representation alongside its private payload.
    if (
      locked ||
      Array.from(event.dataTransfer.types).some((type) => type.startsWith('application/x-romd-'))
    ) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  return (
    <Dropzone
      data-testid={testId}
      className={classes.zone}
      data-compact={compact || undefined}
      data-over={(over && !locked) || undefined}
      role="group"
      aria-label={label}
      aria-busy={loading}
      radius="md"
      disabled={disabled}
      loading={loading}
      openRef={open}
      multiple={!single}
      activateOnKeyboard={false}
      activateOnClick={!!single}
      enablePointerEvents
      inputProps={{
        accept: pickerAccept,
        disabled: locked,
      }}
      validator={validator}
      onDragEnterCapture={guard}
      onDragOverCapture={guard}
      onDropCapture={guard}
      onDragOver={() => setOver(true)}
      onDragLeave={() => setOver(false)}
      // Only the combined callback knows if a single-file drop had rejected extras.
      onDrop={() => {}}
      onDropAny={(accepted, rejected) => {
        setOver(false);
        if (single && accepted.length + rejected.length > 1) {
          setIssue('Choose one file at a time.');
          return;
        }
        setIssue(rejected[0]?.errors[0]?.message);
        if (accepted.length) onDrop(accepted);
      }}
    >
      <Stack gap="sm">
        <div className={classes.content}>
          <div
            className={classes.prompt}
            id={description}
          >
            <span
              className={classes.icon}
              aria-hidden
            >
              <Dropzone.Reject>
                <IconX />
              </Dropzone.Reject>
              <Dropzone.Accept>
                <IconUpload />
              </Dropzone.Accept>
              <Dropzone.Idle>{over && !locked ? <IconUpload /> : <Icon />}</Dropzone.Idle>
            </span>
            <div>
              <Text
                size="sm"
                fw={600}
              >
                <Dropzone.Reject>
                  {single ? 'Choose one file at a time' : 'Check your files'}
                </Dropzone.Reject>
                <Dropzone.Accept>
                  {single ? 'Release to add the file' : 'Release to add files'}
                </Dropzone.Accept>
                <Dropzone.Idle>
                  {over && !locked ? 'Release to check the file' : title}
                </Dropzone.Idle>
              </Text>
              {detail && (
                <Text
                  size={compact ? 'xs' : 'sm'}
                  c="dimmed"
                >
                  {detail}
                </Text>
              )}
            </div>
          </div>
          <Group
            gap="xs"
            className={classes.actions}
          >
            <Button
              {...workspaceActionProps}
              variant="light"
              size={compact ? 'xs' : 'sm'}
              leftSection={single ? undefined : <IconFiles size={16} />}
              disabled={locked}
              aria-describedby={description}
              onClick={(event) => {
                event.stopPropagation();
                open.current?.();
              }}
            >
              {single ? 'Choose file' : 'Browse files'}
            </Button>
            {onBrowseFolder && (
              <Button
                {...workspaceActionProps}
                variant="default"
                leftSection={<IconFolderPlus size={16} />}
                disabled={locked}
                onClick={onBrowseFolder}
              >
                Browse folder
              </Button>
            )}
          </Group>
        </div>
        {issue && (
          <Text
            role="alert"
            size="sm"
            c="red"
          >
            {issue}
          </Text>
        )}
        {children}
      </Stack>
    </Dropzone>
  );
}

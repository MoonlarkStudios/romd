import { Button, Group, Radio, Stack, Text } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useEffectEvent, useState } from 'react';
import {
  type FirmwareItem,
  type FirmwareRequest,
  type FirmwareSource,
  fetchFirmwarePlan,
  resolveFirmware,
} from '../../services/browserFirmware';
import classes from './FirmwarePicker.module.css';

interface FirmwarePickerProps {
  request: FirmwareRequest;
  manual: boolean;
  onChoose: (choice: FirmwareSource) => void;
}

function describeFirmware(item: FirmwareItem, items: FirmwareItem[]): string {
  const duplicates = items.filter(
    (other) => other !== item && other.name === item.name && other.fileName === item.fileName,
  );
  if (!duplicates.length) return item.fileName;
  // Extend the prefix only if another identically labeled file shares it.
  let length = 8;
  while (
    length < item.sha256.length &&
    duplicates.some((other) => other.sha256.startsWith(item.sha256.slice(0, length)))
  ) {
    length += 4;
  }
  return `${item.fileName} · SHA-256 ${item.sha256.slice(0, length)}`;
}

export function FirmwarePicker({ request, manual, onChoose }: FirmwarePickerProps) {
  const [attempt, setAttempt] = useState(0);
  const list = useQuery({
    queryKey: [
      'browser-firmware',
      request.preferenceKey,
      manual,
      attempt,
    ],
    queryFn: ({ signal }) => fetchFirmwarePlan(request, manual || attempt > 0, signal),
    gcTime: 0,
    retry: false,
    refetchOnMount: 'always',
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const [selection, setSelection] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const plan = list.isSuccess && !list.isFetching ? list.data : undefined;
  const manualFallback = request.optional && plan?.kind === 'no-match' && (manual || attempt > 0);
  const finish = useEffectEvent(onChoose);
  useEffect(() => {
    if (!plan || manualFallback || (plan.kind === 'choose' && !confirmed)) return;
    const controller = new AbortController();
    const { signal } = controller;
    void resolveFirmware(request, plan, confirmed, signal).then(
      (choice) => {
        if (!signal.aborted) finish(choice);
      },
      () => {
        if (!signal.aborted) setFailed(true);
      },
    );
    return () => controller.abort();
  }, [
    request,
    manualFallback,
    plan,
    confirmed,
  ]);

  const selected =
    plan?.kind === 'choose'
      ? (plan.items.find((item) => item.sha256 === selection) ?? plan.initial)
      : undefined;
  return (
    <Stack
      gap="sm"
      align="center"
      className={classes.picker}
    >
      <Text className="romd-card-title">{request.label}</Text>
      {list.isError || failed ? (
        <>
          <Text role="alert">
            {list.isError
              ? 'Could not check ROMD for a BIOS.'
              : 'Could not download and verify the BIOS.'}{' '}
            Try again or use a local file.
          </Text>
          <Button
            onClick={() => {
              setFailed(false);
              setConfirmed(null);
              setAttempt((current) => current + 1);
            }}
          >
            Try again
          </Button>
        </>
      ) : !plan ? (
        <Text role="status">Checking ROMD for a BIOS…</Text>
      ) : manualFallback ? (
        <Text>No matching BIOS is available from ROMD.</Text>
      ) : plan.kind === 'choose' && selected && !confirmed ? (
        plan.items.length === 1 ? (
          <div>
            <Text className="romd-body">{selected.name}</Text>
            <Text className="romd-metadata">{selected.fileName}</Text>
          </div>
        ) : (
          <Radio.Group
            aria-label="BIOS from ROMD"
            value={selected.sha256}
            onChange={setSelection}
          >
            <Stack
              gap="xs"
              ta="left"
            >
              {plan.items.map((item) => (
                <Radio
                  key={item.sha256}
                  value={item.sha256}
                  label={item.name}
                  description={describeFirmware(item, plan.items)}
                  classNames={{
                    labelWrapper: classes.labelWrapper,
                    label: classes.choiceText,
                    description: classes.choiceText,
                  }}
                />
              ))}
            </Stack>
          </Radio.Group>
        )
      ) : (
        plan.kind !== 'no-match' && (
          <Text role="status">
            Verifying {plan.kind === 'automatic' ? plan.item.name : selected?.name}…
          </Text>
        )
      )}
      <Group
        justify="center"
        gap="xs"
      >
        {!failed && selected && !confirmed && (
          <Button onClick={() => setConfirmed(selected.sha256)}>Use ROMD BIOS</Button>
        )}
        {request.optional && (
          <Button
            variant="default"
            onClick={() =>
              onChoose({
                source: 'builtin',
              })
            }
          >
            Use built-in BIOS
          </Button>
        )}
        <Button
          variant="subtle"
          onClick={() =>
            onChoose({
              source: 'local',
            })
          }
        >
          Use a local file
        </Button>
      </Group>
    </Stack>
  );
}

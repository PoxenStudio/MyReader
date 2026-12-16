import clsx from 'clsx';
import React, { useEffect, useState } from 'react';
import { MdChevronRight } from 'react-icons/md';
import { RiRssLine, RiCloudLine, RiHardDrive2Line } from 'react-icons/ri';
import { isTauriAppPlatform } from '@/services/environment';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useKeyDownActions } from '@/hooks/useKeyDownActions';
import { useSettingsStore } from '@/store/settingsStore';
import { useCustomOPDSStore } from '@/store/customOPDSStore';
import { useWebDAVSyncStore } from '@/store/webdavSyncStore';
import { CatalogManager } from '@/app/opds/components/CatalogManager';
import WebDAVForm from './integrations/WebDAVForm';
import NasDeviceForm from './integrations/NasDeviceForm';
import SubPageHeader from './SubPageHeader';
import { SectionTitle, SettingLabel } from './primitives';

type SubPage = 'webdav' | 'opds' | 'nas' | null;

/**
 * Integrations panel — single point of discovery for external service config:
 * WebDAV sync and OPDS Catalogs.
 *
 * Pattern: boxed list of NavigationRows. Each row pushes the panel into an
 * inline sub-page (with breadcrumb back-navigation matching the Dictionaries
 * pattern) — no nested modals.
 *
 * TODO(design-system): Once we extract BoxedList / NavigationRow primitives,
 * this panel and CustomDictionaries should both consume them instead of
 * inlining the chassis.
 */
const IntegrationsPanel: React.FC = () => {
  const _ = useTranslation();
  const { appService } = useEnv();
  const {
    settings,
    requestedSubPage,
    setRequestedSubPage,
    activeSettingsItemId,
    setActiveSettingsItemId,
  } = useSettingsStore();
  const opdsCatalogs = useCustomOPDSStore((s) => s.catalogs);
  const opdsCount = opdsCatalogs.filter((c) => !c.deletedAt).length;
  // Surface a library-wide WebDAV sync that's mid-flight in the row's
  // status line. Keeps the user from feeling like the run was lost
  // when they back out of the WebDAV sub-page or close the dialog.
  const isWebDAVSyncing = useWebDAVSyncStore((s) => s.isSyncing);

  const [subPage, setSubPage] = useState<SubPage>(null);

  // Android Back / Esc: when any integrations sub-page (WebDAV, OPDS) is
  // open, intercept and step back to the integrations list instead of
  // letting <Dialog>'s listener close the whole Settings dialog. The hook
  // registers its sync `native-key-down` listener *after* <Dialog>'s, and
  // `dispatchSync` walks listeners LIFO — so this one claims Back first
  // when enabled and `return true` consumes the event. When subPage is
  // null the hook is disabled and Back falls through to close the dialog
  // as before.
  useKeyDownActions({
    enabled: subPage !== null,
    onCancel: () => setSubPage(null),
  });

  // Deep-link consumption: when a caller (e.g. OPDS browser close handler)
  // sets `requestedSubPage` in the store before opening the dialog, drill
  // straight into that sub-page on mount and clear the request so it doesn't
  // stick to the next open. Recognised values match the SubPage union.
  useEffect(() => {
    if (!requestedSubPage) return;
    if (
      requestedSubPage === 'webdav' ||
      requestedSubPage === 'opds' ||
      requestedSubPage === 'nas'
    ) {
      setSubPage(requestedSubPage);
      // An explicit sub-page request supersedes any stale palette item id.
      if (activeSettingsItemId?.startsWith('settings.integrations.')) {
        setActiveSettingsItemId(null);
      }
    }
    setRequestedSubPage(null);
  }, [requestedSubPage, activeSettingsItemId, setRequestedSubPage, setActiveSettingsItemId]);

  // Command-palette deep-link: top-level row ids open the matching sub-page
  // directly; field ids inside a sub-page open that sub-page and leave the id
  // set so SettingsDialog's scroll fallback can find the field after render.
  useEffect(() => {
    // An explicit requestedSubPage (e.g. OPDS close handler) wins over a stale
    // palette item id that may still be sitting in the store.
    if (requestedSubPage) return;
    if (!activeSettingsItemId?.startsWith('settings.integrations.')) return;
    if (activeSettingsItemId === 'settings.integrations.nas') {
      setSubPage('nas');
      setActiveSettingsItemId(null);
      return;
    }
    if (activeSettingsItemId === 'settings.integrations.sync') {
      setSubPage('webdav');
      setActiveSettingsItemId(null);
      return;
    }
    if (activeSettingsItemId === 'settings.integrations.catalogs') {
      setSubPage('opds');
      setActiveSettingsItemId(null);
      return;
    }
    if (activeSettingsItemId.startsWith('settings.integrations.nas.')) {
      setSubPage('nas');
    } else if (activeSettingsItemId.startsWith('settings.integrations.webdav.')) {
      setSubPage('webdav');
    }
  }, [activeSettingsItemId, requestedSubPage, setActiveSettingsItemId]);

  // Sub-page wrapper matches the list-view's `my-4 w-full` so the
  // SubPageHeader's "Integrations" label lands at the exact same Y position
  // as the list-view's h2 — clicking a row reads as a navigation morph
  // rather than a layout shift.
  if (subPage === 'nas')
    return (
      <div className='my-4 w-full'>
        <NasDeviceForm onBack={() => setSubPage(null)} />
      </div>
    );
  if (subPage === 'webdav')
    return (
      <div className='my-4 w-full'>
        <WebDAVForm onBack={() => setSubPage(null)} />
      </div>
    );
  if (subPage === 'opds')
    return (
      <div className='my-4 w-full'>
        <SubPageHeader
          parentLabel={_('Integrations')}
          currentLabel={_('OPDS Catalogs')}
          description={_('Browse and download books from online catalogs.')}
          onBack={() => setSubPage(null)}
        />
        <CatalogManager inSubPage />
      </div>
    );

  const webdavStatus = isWebDAVSyncing
    ? _('Syncing…')
    : settings.webdav?.enabled
      ? settings.webdav.username
        ? _('Connected as {{user}}', { user: settings.webdav.username })
        : _('Connected')
      : _('Not connected');
  const opdsStatus =
    opdsCount > 0 ? _('{{count}} catalog', { count: opdsCount }) : _('No catalogs');
  const nasStatus = settings.nas?.enabled ? _('Enabled') : _('Not configured');

  return (
    <div className='my-4 w-full space-y-6'>
      <div className='w-full px-4'>
        <h2 className='mb-1.5 text-lg font-semibold tracking-tight'>{_('Integrations')}</h2>
        <p className='text-base-content/70 text-sm leading-relaxed'>
          {_('Connect MyReader to external services for login, sync and catalogs.')}
        </p>
      </div>

      {isTauriAppPlatform() && !appService?.isIOSApp && (
        <div className='w-full' data-setting-id='settings.integrations.nas'>
          <SectionTitle className='mb-2'>{_('Remote Login')}</SectionTitle>
          <div className='card eink-bordered border-base-200 bg-base-100 overflow-hidden border'>
            <div className='divide-base-200 divide-y'>
              <IntegrationRow
                icon={RiHardDrive2Line}
                title={_('NAS Device')}
                status={nasStatus}
                onClick={() => setSubPage('nas')}
              />
            </div>
          </div>
        </div>
      )}

      <div className='w-full' data-setting-id='settings.integrations.sync'>
        <SectionTitle className='mb-2'>{_('Reading Sync')}</SectionTitle>
        <div className='card eink-bordered border-base-200 bg-base-100 overflow-hidden border'>
          <div className='divide-base-200 divide-y'>
            <IntegrationRow
              icon={RiCloudLine}
              title={_('WebDAV')}
              status={webdavStatus}
              onClick={() => setSubPage('webdav')}
            />
          </div>
        </div>
      </div>

      <div className='w-full' data-setting-id='settings.integrations.catalogs'>
        <SectionTitle className='mb-2'>{_('Content Sources')}</SectionTitle>
        <div className='card eink-bordered border-base-200 bg-base-100 overflow-hidden border'>
          <div className='divide-base-200 divide-y'>
            <IntegrationRow
              icon={RiRssLine}
              title={_('OPDS Catalogs')}
              status={opdsStatus}
              onClick={() => setSubPage('opds')}
            />
          </div>
        </div>
      </div>
    </div>
  );
};

interface IntegrationRowProps {
  icon: React.ElementType;
  title: string;
  status: string;
  onClick: () => void;
}

const IntegrationRow: React.FC<IntegrationRowProps> = ({ icon: Icon, title, status, onClick }) => {
  return (
    <button
      type='button'
      onClick={onClick}
      className={clsx(
        'group flex w-full items-center gap-3 px-4 py-3 text-left',
        'transition-colors duration-150',
        'focus-visible:ring-base-content/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset',
      )}
    >
      <span
        className={clsx(
          'flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full',
          'bg-base-200 text-base-content/70',
          'transition-colors duration-150',
          'group-hover:bg-base-300/70',
        )}
      >
        <Icon className='h-5 w-5' />
      </span>
      <div className='flex min-w-0 flex-1 flex-col gap-0.5'>
        <SettingLabel>{title}</SettingLabel>
        <span className='text-base-content/65 truncate text-[0.85em]'>{status}</span>
      </div>
      <MdChevronRight className='text-base-content/50 h-5 w-5 flex-shrink-0' />
    </button>
  );
};

export default IntegrationsPanel;

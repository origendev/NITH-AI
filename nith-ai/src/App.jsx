import { useCallback, useEffect, useState } from 'react';
import Sidebar from './components/Sidebar';
import TopBar from './components/TopBar';
import ChatArea from './components/ChatArea';
import SettingsModal from './components/SettingsModal';
import FounderPage from './components/FounderPage';
import StarkAssistant from './components/StarkAssistant';
import { useChat } from './hooks/useChat';
import { useTheme } from './hooks/useTheme';
import { useLocalStorage } from './hooks/useLocalStorage';
import { useMediaQuery } from './hooks/useMediaQuery';
import { DEFAULT_MODEL, MODELS } from './services/api';
import { matchShortcut } from './utils/shortcuts';
import { conversationToMarkdown } from './utils/text';

export default function App() {
  const { theme, setTheme, toggle: toggleTheme } = useTheme();
  const [userName, setUserName] = useLocalStorage('nithai.userName', '');
  const [model, setModel] = useLocalStorage('nithai.model', DEFAULT_MODEL);
  const [collapsed, setCollapsed] = useLocalStorage('nithai.sidebarCollapsed', false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [activePage, setActivePage] = useState('chat');
  const [searchTick, setSearchTick] = useState(0);

  const isMobile = useMediaQuery('(max-width: 767px)');
  const safeModel = MODELS.some((m) => m.id === model) ? model : DEFAULT_MODEL;

  const chat = useChat({ model: safeModel });
  const { newChat, selectChat, activeConversation } = chat;

  // Close the drawer when leaving mobile layout.
  useEffect(() => {
    if (!isMobile) setDrawerOpen(false);
  }, [isMobile]);

  const closeDrawer = useCallback(() => setDrawerOpen(false), []);

  const handleNew = useCallback(() => {
    setActivePage('chat');
    newChat();
    setDrawerOpen(false);
  }, [newChat]);

  const handleSelect = useCallback(
    (id) => {
      setActivePage('chat');
      selectChat(id);
      setDrawerOpen(false);
    },
    [selectChat],
  );

  const toggleSidebar = useCallback(() => {
    if (isMobile) setDrawerOpen((open) => !open);
    else setCollapsed((value) => !value);
  }, [isMobile, setCollapsed]);

  const openSearch = useCallback(() => {
    if (isMobile) setDrawerOpen(true);
    else setCollapsed(false);
    setSearchTick((tick) => tick + 1);
  }, [isMobile, setCollapsed]);

  // Global keyboard shortcuts.
  useEffect(() => {
    const onKeyDown = (event) => {
      const action = matchShortcut(event);
      if (!action) return;
      event.preventDefault();
      if (action === 'new-chat') handleNew();
      else if (action === 'search') openSearch();
      else if (action === 'sidebar') toggleSidebar();
      else if (action === 'theme') toggleTheme();
      else if (action === 'settings') setSettingsOpen(true);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleNew, openSearch, toggleSidebar, toggleTheme]);

  // Browser tab title follows the open conversation.
  useEffect(() => {
    if (activePage === 'stark') {
      document.title = 'STARK · Nith AI';
      return;
    }
    if (activePage === 'founder') {
      document.title = 'About us · Nith AI';
      return;
    }
    document.title = activeConversation ? `${activeConversation.title} · Nith AI` : 'Nith AI';
  }, [activeConversation, activePage]);

  const openFounder = useCallback(() => {
    setActivePage('founder');
    setDrawerOpen(false);
  }, []);

  const openStark = useCallback(() => {
    setActivePage('stark');
    setDrawerOpen(false);
  }, []);

  const openSettings = useCallback(() => {
    setDrawerOpen(false);
    setSettingsOpen(true);
  }, []);

  return (
    <div className="flex h-full overflow-hidden bg-surface text-fg">
      <Sidebar
        conversations={chat.conversations}
        activeId={chat.activeId}
        streamingIds={chat.streamingIds}
        userName={userName}
        theme={theme}
        compact={!isMobile && collapsed}
        mobile={isMobile}
        open={drawerOpen}
        searchTick={searchTick}
        activePage={activePage}
        onOpenFounder={openFounder}
        onOpenStark={openStark}
        onSelect={handleSelect}
        onNew={handleNew}
        onRename={chat.renameChat}
        onDelete={chat.deleteChat}
        onToggleTheme={toggleTheme}
        onOpenSettings={openSettings}
        onToggleCollapse={toggleSidebar}
        onClose={closeDrawer}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar
          showMenuButton={isMobile}
          onOpenSidebar={() => setDrawerOpen(true)}
          models={MODELS}
          model={safeModel}
          onModelChange={setModel}
          canShare={!!activeConversation && activeConversation.messages.length > 0}
          getShareText={() => (activeConversation ? conversationToMarkdown(activeConversation, userName) : '')}
          onOpenSettings={openSettings}
        />
        {activePage === 'founder' ? (
          <FounderPage onBack={() => setActivePage('chat')} />
        ) : activePage === 'stark' ? (
          <div className="flex-1 overflow-y-auto p-4 md:p-8">
            <div className="mx-auto w-full max-w-3xl">
              <StarkAssistant />
            </div>
          </div>
        ) : (
          <ChatArea
            conversation={activeConversation}
            isStreaming={chat.isStreaming}
            onSend={chat.send}
            onStop={chat.stop}
            onRegenerate={chat.regenerate}
          />
        )}
      </div>

      {settingsOpen && (
        <SettingsModal
          theme={theme}
          onTheme={setTheme}
          conversationCount={chat.conversations.length}
          onClearAll={chat.clearAll}
          onAboutFounder={() => { setSettingsOpen(false); setActivePage('founder'); }}
          onClose={() => setSettingsOpen(false)}
        />
      )}
    </div>
  );
}

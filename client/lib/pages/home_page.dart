import 'dart:async';

import 'package:material_ui/material_ui.dart';

import '../app_theme.dart';
import '../services/app_state.dart';
import '../services/sse_service.dart';
import '../widgets/common.dart';
import 'chat_page.dart';
import 'contacts_page.dart';
import 'conversations_page.dart';
import 'settings_page.dart';

/// 主界面壳：
/// - 窄屏（安卓手机）：底部导航「会话 / 联系人 / 设置」，聊天页推入。
/// - 宽屏（Windows / 平板，≥900px）：左侧深色导航栏 + 会话列表 + 右侧聊天双栏。
class HomePage extends StatefulWidget {
  final AppState state;
  const HomePage({super.key, required this.state});

  @override
  State<HomePage> createState() => _HomePageState();
}

class _HomePageState extends State<HomePage> {
  int _tab = 0; // 0 会话 1 联系人 2 设置
  int? _selectedPeerId; // 宽屏右栏当前单聊
  int? _selectedGroupId; // 宽屏右栏当前群聊
  int? _highlightMessageId; // 宽屏搜索定位目标
  StreamSubscription<SseEvent>? _eventSub;

  /// 已手动关闭的公告内容；公告换成新内容时横幅重新出现。
  String? _dismissedAnnouncement;

  AppState get state => widget.state;

  String get _title0 => state.serverInfo?.serverName ?? 'TMessage';

  @override
  void initState() {
    super.initState();
    // 新公告即时弹 SnackBar（横幅展示由 serverInfo.announcement 驱动，
    // AppState 收到事件时已更新并 notify）。聊天页在栈顶时也会弹在它上面，
    // 因为 ScaffoldMessenger 是根级共享的。
    _eventSub = state.events.listen((event) {
      if (event.type != 'announcement' &&
          event.data['type'] != 'announcement') {
        return;
      }
      final text = (event.data['text'] ?? event.data['announcement'] ?? '')
          .toString()
          .trim();
      if (text.isEmpty || !mounted) return;
      showAnnouncementToast(context, text);
    });
    // 点击本地通知 -> 打开对应会话
    state.notifications.onTapPeer = (peerId) {
      if (mounted) _openChat(peerId);
    };
    state.notifications.onTapGroup = (groupId) {
      if (mounted) _openGroup(groupId);
    };
  }

  bool get _wide => MediaQuery.sizeOf(context).width >= 900;

  void _openChat(int peerId, {int? highlightMessageId}) {
    if (_wide) {
      setState(() {
        _tab = 0;
        _selectedPeerId = peerId;
        _selectedGroupId = null;
        _highlightMessageId = highlightMessageId;
      });
    } else {
      Navigator.of(context).push(
        MaterialPageRoute(
          builder: (_) => ChatPage(
            state: state,
            peerId: peerId,
            highlightMessageId: highlightMessageId,
          ),
        ),
      );
    }
  }

  void _openGroup(int groupId, {int? highlightMessageId}) {
    if (_wide) {
      setState(() {
        _tab = 0;
        _selectedGroupId = groupId;
        _selectedPeerId = null;
        _highlightMessageId = highlightMessageId;
      });
    } else {
      Navigator.of(context).push(
        MaterialPageRoute(
          builder: (_) => ChatPage(
            state: state,
            groupId: groupId,
            highlightMessageId: highlightMessageId,
          ),
        ),
      );
    }
  }

  @override
  void dispose() {
    _eventSub?.cancel();
    super.dispose();
  }

  /// 公告横幅：无公告 / 已关闭当前这条时不占位。
  Widget _announcementBanner() {
    final text = state.serverInfo?.announcement ?? '';
    if (text.isEmpty || text == _dismissedAnnouncement) {
      return const SizedBox.shrink();
    }
    return AnnouncementBanner(
      text: text,
      onDismiss: () => setState(() => _dismissedAnnouncement = text),
    );
  }

  @override
  Widget build(BuildContext context) {
    final wide = MediaQuery.sizeOf(context).width >= 900;
    return wide ? _buildWide() : _buildNarrow();
  }

  // ---------------------------------------------------------- 窄屏

  Widget _buildNarrow() {
    return Scaffold(
      appBar: AppBar(
        title: Row(
          children: [
            Text(switch (_tab) {
              1 => '联系人',
              2 => '设置',
              _ => _title0,
            }),
            if (!state.sseConnected) ...[
              const SizedBox(width: 10),
              const Text(
                '重连中…',
                style: TextStyle(fontSize: 12.5, color: TmColors.muted),
              ),
            ],
          ],
        ),
        actions: [
          if (state.me != null)
            Padding(
              padding: const EdgeInsets.only(right: 14),
              child: GestureDetector(
                onTap: () => setState(() => _tab = 2),
                child: TmAvatar(
                  user: state.me!,
                  size: 34,
                  imageUrl: state.mediaUrl(state.me!.avatar),
                  headers: state.mediaHeaders,
                ),
              ),
            ),
        ],
      ),
      body: Column(
        children: [
          _announcementBanner(),
          Expanded(
            child: IndexedStack(
              index: _tab,
              children: [
                ConversationsPage(
                  state: state,
                  onOpenChat: _openChat,
                  onOpenGroup: _openGroup,
                ),
                ContactsPage(
                  state: state,
                  onOpenChat: (id) => _openChat(id),
                  onOpenGroup: (id) => _openGroup(id),
                ),
                SettingsPage(state: state),
              ],
            ),
          ),
        ],
      ),
      bottomNavigationBar: ListenableBuilder(
        listenable: state,
        builder: (context, _) => NavigationBar(
          selectedIndex: _tab,
          onDestinationSelected: (i) => setState(() => _tab = i),
          destinations: [
            NavigationDestination(
              icon: Badge(
                isLabelVisible: state.totalUnread > 0,
                label: Text(
                  state.totalUnread > 99 ? '99+' : '${state.totalUnread}',
                ),
                child: const Icon(Icons.chat_bubble_outline),
              ),
              selectedIcon: Badge(
                isLabelVisible: state.totalUnread > 0,
                label: Text(
                  state.totalUnread > 99 ? '99+' : '${state.totalUnread}',
                ),
                child: const Icon(Icons.chat_bubble),
              ),
              label: '会话',
            ),
            const NavigationDestination(
              icon: Icon(Icons.people_outline),
              selectedIcon: Icon(Icons.people),
              label: '联系人',
            ),
            const NavigationDestination(
              icon: Icon(Icons.settings_outlined),
              selectedIcon: Icon(Icons.settings),
              label: '设置',
            ),
          ],
        ),
      ),
    );
  }

  // ---------------------------------------------------------- 宽屏双栏

  Widget _buildWide() {
    return Scaffold(
      body: Column(
        children: [
          _announcementBanner(),
          Expanded(child: _buildWideContent()),
        ],
      ),
    );
  }

  Widget _buildWideContent() {
    return Row(
      children: [
        // 左侧深色导航栏（微信桌面版式）
        Container(
          width: 72,
          color: const Color(0xFF2E3338),
          child: SafeArea(
            child: Column(
              children: [
                const SizedBox(height: 18),
                if (state.me != null)
                  TmAvatar(
                    user: state.me!,
                    size: 44,
                    imageUrl: state.mediaUrl(state.me!.avatar),
                    headers: state.mediaHeaders,
                  ),
                const SizedBox(height: 26),
                _railButton(
                  0,
                  Icons.chat_bubble_outline,
                  Icons.chat_bubble,
                  '会话',
                  badge: state.totalUnread,
                ),
                _railButton(1, Icons.people_outline, Icons.people, '联系人'),
                const Spacer(),
                _railButton(2, Icons.settings_outlined, Icons.settings, '设置'),
                const SizedBox(height: 18),
              ],
            ),
          ),
        ),
        if (_tab == 2)
          Expanded(
            child: Column(
              children: [
                _paneHeader('设置'),
                Expanded(
                  child: Center(
                    child: ConstrainedBox(
                      constraints: const BoxConstraints(maxWidth: 760),
                      child: SettingsPage(state: state),
                    ),
                  ),
                ),
              ],
            ),
          )
        else ...[
          // 中间列表栏
          SizedBox(
            width: 340,
            child: Column(
              children: [
                _paneHeader(_tab == 0 ? '会话' : '联系人'),
                Expanded(
                  child: _tab == 0
                      ? ConversationsPage(
                          state: state,
                          selectedPeerId: _selectedPeerId,
                          selectedGroupId: _selectedGroupId,
                          onOpenChat: _openChat,
                          onOpenGroup: _openGroup,
                        )
                      : ContactsPage(
                          state: state,
                          selectedPeerId: _selectedPeerId,
                          onOpenChat: (id) => _openChat(id),
                          onOpenGroup: (id) => _openGroup(id),
                        ),
                ),
              ],
            ),
          ),
          const VerticalDivider(width: 1, thickness: 1),
          // 右侧聊天栏
          Expanded(
            child: ListenableBuilder(
              listenable: state,
              builder: (context, _) {
                if (_selectedGroupId != null &&
                    state.groupOf(_selectedGroupId!) != null) {
                  return ChatPage(
                    key: ValueKey(
                      'group-$_selectedGroupId-$_highlightMessageId',
                    ),
                    state: state,
                    groupId: _selectedGroupId,
                    showBack: false,
                    highlightMessageId: _highlightMessageId,
                  );
                }
                if (_selectedPeerId != null) {
                  return ChatPage(
                    key: ValueKey('chat-$_selectedPeerId-$_highlightMessageId'),
                    state: state,
                    peerId: _selectedPeerId,
                    showBack: false,
                    highlightMessageId: _highlightMessageId,
                  );
                }
                return const EmptyState(
                  icon: Icons.chat_bubble_outline,
                  title: '选择一个会话开始聊天',
                );
              },
            ),
          ),
        ],
      ],
    );
  }

  Widget _paneHeader(String title) {
    return Container(
      height: 56,
      color: TmColors.appBar,
      padding: const EdgeInsets.symmetric(horizontal: 16),
      alignment: Alignment.centerLeft,
      child: Row(
        children: [
          Text(
            title,
            style: const TextStyle(fontSize: 16.5, fontWeight: FontWeight.w600),
          ),
          if (!state.sseConnected) ...[
            const SizedBox(width: 10),
            const Text(
              '重连中…',
              style: TextStyle(fontSize: 12.5, color: TmColors.muted),
            ),
          ],
        ],
      ),
    );
  }

  Widget _railButton(
    int index,
    IconData icon,
    IconData activeIcon,
    String label, {
    int badge = 0,
  }) {
    final selected = _tab == index;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 6),
      child: InkWell(
        borderRadius: BorderRadius.circular(12),
        onTap: () => setState(() => _tab = index),
        child: Container(
          width: 56,
          padding: const EdgeInsets.symmetric(vertical: 8),
          decoration: BoxDecoration(
            color: selected ? const Color(0xFF3E454D) : Colors.transparent,
            borderRadius: BorderRadius.circular(12),
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Badge(
                isLabelVisible: badge > 0,
                label: Text(badge > 99 ? '99+' : '$badge'),
                child: Icon(
                  selected ? activeIcon : icon,
                  color: selected
                      ? tmShiftLightness(
                          Theme.of(context).colorScheme.primary,
                          0.12,
                        )
                      : const Color(0xFFB8BEC5),
                  size: 25,
                ),
              ),
              const SizedBox(height: 3),
              Text(
                label,
                style: TextStyle(
                  fontSize: 11.5,
                  color: selected ? Colors.white : const Color(0xFFB8BEC5),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

import 'dart:async';

import 'package:material_ui/material_ui.dart';

import '../api/api_client.dart';
import '../app_theme.dart';
import '../models/models.dart';
import '../services/app_state.dart';
import '../widgets/common.dart';

/// 全局搜索：关键词 + 类型筛选（全部/消息/联系人/群聊），结果高亮，
/// 点击跳到对应会话；消息结果带 messageId，聊天页定位高亮。
class SearchPage extends StatefulWidget {
  final AppState state;

  /// 打开单聊（highlightMessageId 非空时定位到该消息）。
  final void Function(int peerId, {int? highlightMessageId}) onOpenChat;

  /// 打开群聊（highlightMessageId 非空时定位到该消息）。
  final void Function(int groupId, {int? highlightMessageId}) onOpenGroup;

  const SearchPage({
    super.key,
    required this.state,
    required this.onOpenChat,
    required this.onOpenGroup,
  });

  @override
  State<SearchPage> createState() => _SearchPageState();
}

class _SearchPageState extends State<SearchPage> {
  final _controller = TextEditingController();
  String _type = 'all'; // all | message | user | group
  String _keyword = '';
  List<SearchResultItem> _results = const [];
  bool _loading = false;
  String? _error;
  Timer? _debounce;
  int _requestSeq = 0;

  static const _types = <(String, String)>[
    ('all', '全部'),
    ('message', '消息'),
    ('user', '联系人'),
    ('group', '群聊'),
  ];

  @override
  void dispose() {
    _debounce?.cancel();
    _controller.dispose();
    super.dispose();
  }

  void _onKeywordChanged(String value) {
    _keyword = value.trim();
    _debounce?.cancel();
    if (_keyword.isEmpty) {
      setState(() {
        _results = const [];
        _error = null;
        _loading = false;
      });
      return;
    }
    _debounce = Timer(const Duration(milliseconds: 350), _search);
    setState(() {});
  }

  Future<void> _search() async {
    final keyword = _keyword;
    if (keyword.isEmpty) return;
    final seq = ++_requestSeq;
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final results = await widget.state.api!.searchAll(
        query: keyword,
        type: _type,
      );
      if (!mounted || seq != _requestSeq) return;
      setState(() {
        _results = results;
        _loading = false;
      });
    } on ApiException catch (e) {
      if (!mounted || seq != _requestSeq) return;
      setState(() {
        _loading = false;
        _error = e.message;
        _results = const [];
      });
    } catch (e) {
      if (!mounted || seq != _requestSeq) return;
      setState(() {
        _loading = false;
        _error = '搜索失败：$e';
        _results = const [];
      });
    }
  }

  void _open(SearchResultItem item) {
    final state = widget.state;
    switch (item.kind) {
      case 'user':
        final peerId = item.peerIdFor(state.me?.id) ?? item.id;
        if (peerId > 0) widget.onOpenChat(peerId);
      case 'group':
        final groupId = item.groupId ?? item.id;
        if (groupId > 0) widget.onOpenGroup(groupId);
      default: // message
        if (item.groupId != null && item.groupId! > 0) {
          widget.onOpenGroup(
            item.groupId!,
            highlightMessageId: item.messageId,
          );
        } else {
          final peerId = item.peerIdFor(state.me?.id);
          if (peerId != null && peerId > 0) {
            widget.onOpenChat(peerId, highlightMessageId: item.messageId);
          } else {
            showToast(context, '无法定位这条消息所在的会话');
          }
        }
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: TextField(
          controller: _controller,
          autofocus: true,
          textInputAction: TextInputAction.search,
          onChanged: _onKeywordChanged,
          onSubmitted: (_) => _search(),
          decoration: InputDecoration(
            hintText: '搜索消息、联系人、群聊',
            prefixIcon: const Icon(Icons.search, size: 20),
            suffixIcon: _keyword.isEmpty
                ? null
                : IconButton(
                    icon: const Icon(Icons.close, size: 19),
                    tooltip: '清空',
                    onPressed: () {
                      _controller.clear();
                      _onKeywordChanged('');
                    },
                  ),
            filled: true,
            fillColor: Colors.white,
            isDense: true,
            contentPadding: const EdgeInsets.symmetric(vertical: 9),
            border: OutlineInputBorder(
              borderRadius: BorderRadius.circular(10),
              borderSide: BorderSide.none,
            ),
            enabledBorder: OutlineInputBorder(
              borderRadius: BorderRadius.circular(10),
              borderSide: BorderSide.none,
            ),
            focusedBorder: OutlineInputBorder(
              borderRadius: BorderRadius.circular(10),
              borderSide: BorderSide.none,
            ),
          ),
        ),
      ),
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(14, 10, 14, 4),
            child: Row(
              children: [
                for (final (value, label) in _types)
                  Padding(
                    padding: const EdgeInsets.only(right: 8),
                    child: ChoiceChip(
                      label: Text(label),
                      selected: _type == value,
                      onSelected: (_) {
                        setState(() => _type = value);
                        if (_keyword.isNotEmpty) _search();
                      },
                    ),
                  ),
              ],
            ),
          ),
          Expanded(child: _buildBody()),
        ],
      ),
    );
  }

  Widget _buildBody() {
    if (_keyword.isEmpty) {
      return const EmptyState(
        icon: Icons.search,
        title: '搜索聊天记录',
        subtitle: '输入关键词，查找消息、联系人和群聊',
      );
    }
    if (_loading) {
      return const Center(child: CircularProgressIndicator());
    }
    if (_error != null) {
      return EmptyState(
        icon: Icons.cloud_off_outlined,
        title: '搜索失败',
        subtitle: _error,
      );
    }
    if (_results.isEmpty) {
      return EmptyState(
        icon: Icons.search_off_outlined,
        title: '没有找到「$_keyword」',
        subtitle: '换个关键词或类型试试',
      );
    }
    return ListView.separated(
      itemCount: _results.length,
      separatorBuilder: (_, _) =>
          const Divider(indent: 78, height: 0.7, thickness: 0.7),
      itemBuilder: (_, i) => _row(_results[i]),
    );
  }

  Widget _row(SearchResultItem item) {
    final state = widget.state;
    final Widget avatar;
    if (item.kind == 'group' ||
        (item.kind == 'message' && (item.groupId ?? 0) > 0)) {
      final g = item.groupId == null ? null : state.groupOf(item.groupId!);
      avatar = g != null
          ? TmGroupAvatar(
              group: g,
              size: 46,
              imageUrl: state.mediaUrl(g.avatar),
              headers: state.mediaHeaders,
            )
          : _iconAvatar(Icons.groups_outlined);
    } else if (item.kind == 'user') {
      final s = state.summaryOf(item.id);
      avatar = s != null
          ? TmAvatar(
              user: s.user,
              size: 46,
              imageUrl: state.mediaUrl(s.user.avatar),
              headers: state.mediaHeaders,
            )
          : _iconAvatar(Icons.person_outline);
    } else {
      final peerId = item.peerIdFor(state.me?.id);
      final s = peerId == null ? null : state.summaryOf(peerId);
      avatar = s != null
          ? TmAvatar(
              user: s.user,
              size: 46,
              imageUrl: state.mediaUrl(s.user.avatar),
              headers: state.mediaHeaders,
            )
          : _iconAvatar(Icons.chat_bubble_outline);
    }
    return Material(
      color: Colors.white,
      child: InkWell(
        onTap: () => _open(item),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
          child: Row(
            children: [
              avatar,
              const SizedBox(width: 13),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Expanded(
                          child: HighlightText(
                            text: item.title,
                            keyword: _keyword,
                            style: const TextStyle(
                              fontSize: 15.5,
                              fontWeight: FontWeight.w500,
                              color: TmColors.text,
                            ),
                          ),
                        ),
                        if (item.createdAt != null)
                          Text(
                            formatListTime(item.createdAt),
                            style: const TextStyle(
                              fontSize: 12,
                              color: TmColors.muted,
                            ),
                          ),
                      ],
                    ),
                    const SizedBox(height: 3),
                    Row(
                      children: [
                        Container(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 6,
                            vertical: 1,
                          ),
                          decoration: BoxDecoration(
                            color: TmColors.greenSoft,
                            borderRadius: BorderRadius.circular(6),
                          ),
                          child: Text(
                            item.kindLabel,
                            style: const TextStyle(
                              fontSize: 11,
                              color: TmColors.greenDark,
                            ),
                          ),
                        ),
                        const SizedBox(width: 7),
                        Expanded(
                          child: HighlightText(
                            text: item.subtitle,
                            keyword: _keyword,
                            maxLines: 2,
                            style: const TextStyle(
                              fontSize: 13,
                              color: TmColors.muted,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _iconAvatar(IconData icon) {
    return Container(
      width: 46,
      height: 46,
      decoration: BoxDecoration(
        color: const Color(0xFFE8EAED),
        borderRadius: BorderRadius.circular(12),
      ),
      child: Icon(icon, color: TmColors.text2),
    );
  }
}

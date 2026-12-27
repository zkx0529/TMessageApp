import 'package:material_ui/material_ui.dart';

import '../app_theme.dart';
import '../services/app_state.dart';
import '../widgets/common.dart';

/// 多选联系人页（建群选成员 / 群里加人共用）。
/// 返回选中的 userId 列表；取消返回 null。
class MemberPickerPage extends StatefulWidget {
  final AppState state;
  final String title;
  final String confirmLabel;

  /// 已在群里的人（不可再选，显示「已在群里」）。
  final Set<int> excludeIds;

  const MemberPickerPage({
    super.key,
    required this.state,
    this.title = '选择联系人',
    this.confirmLabel = '确定',
    this.excludeIds = const {},
  });

  @override
  State<MemberPickerPage> createState() => _MemberPickerPageState();
}

class _MemberPickerPageState extends State<MemberPickerPage> {
  final Set<int> _selected = {};
  String _keyword = '';

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: Text(widget.title),
        actions: [
          Padding(
            padding: const EdgeInsets.only(right: 12),
            child: FilledButton(
              onPressed: _selected.isEmpty
                  ? null
                  : () => Navigator.of(context).pop(_selected.toList()),
              style: FilledButton.styleFrom(
                minimumSize: const Size(76, 38),
                padding: const EdgeInsets.symmetric(horizontal: 14),
              ),
              child: Text(
                _selected.isEmpty
                    ? widget.confirmLabel
                    : '${widget.confirmLabel}（${_selected.length}）',
              ),
            ),
          ),
        ],
      ),
      body: ListenableBuilder(
        listenable: widget.state,
        builder: (context, _) {
          var list = widget.state.contacts;
          if (_keyword.isNotEmpty) {
            list = list
                .where(
                  (u) =>
                      u.user.displayName.contains(_keyword) ||
                      u.user.username.contains(_keyword),
                )
                .toList();
          }
          return Column(
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(14, 10, 14, 8),
                child: TextField(
                  onChanged: (v) => setState(() => _keyword = v.trim()),
                  decoration: InputDecoration(
                    hintText: '搜索联系人',
                    prefixIcon: const Icon(Icons.search, size: 20),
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
              Expanded(
                child: list.isEmpty
                    ? const EmptyState(
                        icon: Icons.people_outline,
                        title: '没有可选择的联系人',
                      )
                    : ListView.builder(
                        itemCount: list.length,
                        itemBuilder: (_, i) {
                          final s = list[i];
                          final excluded = widget.excludeIds.contains(
                            s.user.id,
                          );
                          final checked = _selected.contains(s.user.id);
                          return Material(
                            color: Colors.white,
                            child: InkWell(
                              onTap: excluded
                                  ? null
                                  : () => setState(() {
                                      if (checked) {
                                        _selected.remove(s.user.id);
                                      } else {
                                        _selected.add(s.user.id);
                                      }
                                    }),
                              child: Padding(
                                padding: const EdgeInsets.symmetric(
                                  horizontal: 14,
                                  vertical: 9,
                                ),
                                child: Row(
                                  children: [
                                    Checkbox(
                                      value: excluded ? true : checked,
                                      onChanged: excluded
                                          ? null
                                          : (_) => setState(() {
                                              if (checked) {
                                                _selected.remove(s.user.id);
                                              } else {
                                                _selected.add(s.user.id);
                                              }
                                            }),
                                    ),
                                    TmAvatar(
                                      user: s.user,
                                      size: 44,
                                      imageUrl: widget.state.mediaUrl(
                                        s.user.avatar,
                                      ),
                                      headers: widget.state.mediaHeaders,
                                      showOnlineDot: true,
                                    ),
                                    const SizedBox(width: 12),
                                    Expanded(
                                      child: Column(
                                        crossAxisAlignment:
                                            CrossAxisAlignment.start,
                                        children: [
                                          Text(
                                            s.user.displayName,
                                            maxLines: 1,
                                            overflow: TextOverflow.ellipsis,
                                            style: TextStyle(
                                              fontSize: 15.5,
                                              color: excluded
                                                  ? TmColors.muted
                                                  : TmColors.text,
                                            ),
                                          ),
                                          Text(
                                            excluded
                                                ? '已在群里'
                                                : '@${s.user.username}',
                                            style: const TextStyle(
                                              fontSize: 12.5,
                                              color: TmColors.muted,
                                            ),
                                          ),
                                        ],
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                            ),
                          );
                        },
                      ),
              ),
            ],
          );
        },
      ),
    );
  }
}

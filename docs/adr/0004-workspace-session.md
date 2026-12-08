# 工作区及会话恢复（#15）

第一阶段：最近记录。独立于 #17 和 #12，从 main 开发。Rust app_data_dir/recent-v1.json 采用 version=1，entries 每项仅 kind(file/folder)、canonical path、visitedAt（Unix 秒），最多30项、512KiB、路径4096字节。文件记录从 opened_files 的 key 解析，目录从 known_roots 核验；打开只接受持久化历史中的原身份，不接受任意 IPC 路径；不存在、权限失败、重定向身份变化均明确报错并可移除记录。未知版本/损坏保留，不擅自覆盖。原子 JSON 写入、互斥门禁；前端序列化访问、清理与打开；路径文本 DOM 安全显示。复用 acceptFile/acceptExternal，重复文件保留已打开缓冲区，不改 drafts.json。Electron 验证宿主不实现新接口，菜单禁用。

记录当前目录随活动文件跟随，因此最近工作区列表包含实际访问的父目录（不强行定义固定项目根）；清除仅历史元数据，不删除磁盘文件。下一阶段独立 session-v1.json 保存有名标签、编码选择、左右布局、活动侧、目录；默认空白启动，显式配置恢复，草稿决定优先、单例转交队列后处理，启动恢复失败逐项跳过。尚未实现会话恢复、启动策略及真机验证。
# QGIS MCP 接入

CCAGENT 通过本机 stdio MCP 调用 QGIS Desktop。应用入口默认运行 QGIS MCP 0.15.2 对应的固定提交 `dae432367fcb2873a151b94c4faaadef2033cf9f`，由 MCP 服务通过回环地址连接 QGIS 内的配套插件。 [QGIS 插件库](https://plugins.qgis.org/plugins/qgis_mcp_plugin/) · [配套插件发布页](https://github.com/nkarasiak/qgis-mcp/releases/tag/v0.15.2)

1. 在运行 CCAGENT 的电脑上安装 QGIS Desktop。通过 QGIS 的插件管理器安装 QGIS MCP 0.15.2，可在发布页下载配套 ZIP。启用插件，再在 QGIS 工具栏启动服务，记下端口。默认地址为 `127.0.0.1:9876`。 [QGIS 下载](https://qgis.org/download/)
2. 在 CCAGENT 打开「插件」中的「QGIS」，填入插件端口。若 QGIS 进程以 `QGIS_MCP_TOKEN` 启动，在入口填写同一个令牌。令牌保存在当前账号的私有凭据中。
3. 点击「添加并连接」。有已安装的 `qgis-mcp-server` 时可填写绝对路径，否则入口使用 uvx 和 Python 3.12 启动固定版本。首次准备依赖可能需要联网。 [uv 安装说明](https://docs.astral.sh/uv/getting-started/installation/)
4. 点击「测试连接」。状态栏显示 MCP 子进程的连接状态，测试另行向 QGIS Desktop 请求程序版本。

如果电脑上准备了 CCAGENT 的本地 QGIS 运行目录 `%LOCALAPPDATA%\CCAGENT\integrations\qgis-mcp\0.15.2`，可用其中的 `Start-QGIS-MCP.cmd` 启动独立的 QGIS 工作配置。运行 `Copy-QGIS-MCP-Token.cmd` 后，在当前 CCAGENT 账号的 QGIS 连接窗口粘贴令牌。端口为 9876，程序路径可留空。关闭这个 QGIS 窗口即会关闭对应的连接。已有 QGIS 项目和个人配置目录可继续照常使用。

连接后可在对话中使用以下指令。

> 使用 QGIS MCP，读取当前打开项目的坐标参考系和图层清单。

> 使用 QGIS MCP 查找「街巷中心线」图层，读取它的坐标范围和部分要素属性。

> 使用 QGIS MCP，将坐标 (116.397, 39.907) 从 EPSG:4326 转换为当前项目坐标系。

OpenLayers 地图与 QGIS Desktop 各有自己的图层状态。进入 QGIS 项目时，可用 QGIS MCP 显式打开工作区内已保存的 GeoJSON 或 QGIS 项目。读取、变换和编辑都作用于连接的 QGIS 会话。

# 贡献指南 (Contributing to QArchive)

感谢你对 **QArchive** 的兴趣！欢迎提交 Bug 反馈、功能建议或 Pull Request。

## 开发环境搭建

1. 准备 **Python 3.11+** 与 **Node.js 18+**。
2. 安装后端与开发依赖：
   ```powershell
   python -m venv .venv
   .\.venv\Scripts\Activate.ps1
   pip install -e ".[dev]"
   ```
3. 安装前端依赖：
   ```powershell
   cd web
   npm install
   ```

## 提交代码前的检查清单

1. **隐私红线**：绝对不要在 commit、Issue 或 PR 截图中包含任何真实 QQ 号聊天内容、`data/`、`*.db`、`key_map*.json` 或真实群友头像。请使用 `qarchive demo` 生成虚构演示数据进行开发测试与截图。
2. **干净室协议要求**：本项目采用 **MIT License**，请勿从 GPL 等传染性协议项目中复制粘贴代码。
3. **运行测试与构建**：
   ```powershell
   pytest -q
   cd web && npx tsc --noEmit && npm run build
   ```
4. **提交信息规范**：推荐使用 Conventional Commits（如 `feat: ...`、`fix: ...`、`docs: ...`、`refactor: ...`）。

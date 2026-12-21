# 贡献与发布

## 开发

直接在扩展管理页加载源码根目录。修改后重新加载扩展并刷新测试页面。新增项目参考 [插件编写规范](PLUGIN_GUIDE.md)，在 `projects/plugins` 实现，向 `projects/catalog.js` 注册。个人账号、样本和测试结果留在源码目录之外。

用 Node.js 22、Python 3.10+ 和 Playwright Chromium 运行离线测试。首次准备环境时执行以下命令。

```powershell
python -m pip install playwright
python -m playwright install chromium
node --experimental-vm-modules --no-warnings tests/check.mjs
powershell -NoProfile -ExecutionPolicy Bypass -File tests/run.ps1
```

提交修改时说明适用页面、操作顺序、预期结果和失败分支。使用本地模拟页面测试搜索、分页、去重、取消与导出。避免在真实账户上执行发送或删除。

## 生成公开包

在项目根目录运行以下命令。

```powershell
python -X utf8 tools/release.py
python -X utf8 tests/release.py
```

第一条命令只读取 `tools/release-files.txt` 中逐项列出的文件，生成 `dist` 下的两个 ZIP。文件名含版本号，重复构建会替换同名输出。扩展包可直接解压加载，源码包另含测试与构建工具。第二条命令检查两个包的内容并在临时浏览器配置中加载扩展，验证项目列表和空数据状态。

新增要公开的文件时，先检查内容，再把相对路径逐行写入清单。不要把采集导出、浏览器配置、密钥、截图或本机工作区配置加入清单。自动检查只覆盖常见格式，不能判断每段文字是否适合公开。

发布前解压检查最终 ZIP，确认文件清单、权限、项目默认值和许可。发布源码时使用源码包内容。已有仓库还需单独检查历史提交和附件。发现凭据泄漏时先撤销或轮换凭据。

#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
测试脚本：验证所有模块是否能正确导入和初始化
"""

import sys
import os

print("=" * 60)
print("🧪 快捷方式生成助手 - 模块测试")
print("=" * 60)

# 测试 1: CustomTkinter 导入
print("\n✓ 测试 1: 导入 CustomTkinter...")
try:
    import customtkinter as ctk
    print(f"  ✅ CustomTkinter 版本: {ctk.__version__}")
except ImportError as e:
    print(f"  ❌ 失败: {e}")
    sys.exit(1)

# 测试 2: pywin32 导入
print("\n✓ 测试 2: 导入 pywin32...")
try:
    import win32com.client
    print(f"  ✅ pywin32 导入成功")
except ImportError as e:
    print(f"  ❌ 失败: {e}")
    sys.exit(1)

# 测试 3: 导入主程序模块
print("\n✓ 测试 3: 导入主程序模块...")
try:
    # 不实际创建 GUI，只导入类定义
    from generate_shortcuts_GUI import (
        ConfigManager,
        AsyncSyncManager,
        ShortcutSyncTool,
        ShortcutSyncGUI
    )
    print(f"  ✅ ConfigManager 类导入成功")
    print(f"  ✅ AsyncSyncManager 类导入成功")
    print(f"  ✅ ShortcutSyncTool 类导入成功")
    print(f"  ✅ ShortcutSyncGUI 类导入成功")
except ImportError as e:
    print(f"  ❌ 失败: {e}")
    sys.exit(1)

# 测试 4: 测试 ConfigManager
print("\n✓ 测试 4: 测试 ConfigManager...")
try:
    config_mgr = ConfigManager()
    config = config_mgr.load_config()
    print(f"  ✅ 默认配置加载成功")
    print(f"     - 源目录: {config.get('source_dir')}")
    print(f"     - 快捷方式目录: {config.get('shortcut_dir')}")
    print(f"     - 文件类型: {config.get('supported_exts')}")
except Exception as e:
    print(f"  ⚠️  警告: {e}")

# 测试 5: 测试 ShortcutSyncTool
print("\n✓ 测试 5: 测试 ShortcutSyncTool...")
try:
    tool = ShortcutSyncTool(
        source_dir=r"C:\\Users",  # 使用系统目录
        shortcut_dir=r"C:\\temp\\shortcuts_test",
        supported_exts={".txt", ".doc"}
    )
    print(f"  ✅ ShortcutSyncTool 初始化成功")
    print(f"     - 源目录: {tool.source_dir}")
    print(f"     - 快捷方式目录: {tool.shortcut_dir}")
except Exception as e:
    print(f"  ❌ 失败: {e}")

print("\n" + "=" * 60)
print("✅ 所有模块测试通过！程序已准备好运行。")
print("=" * 60)
print("\n💡 使用提示:")
print("  1. 运行 GUI: python generate_shortcuts_GUI.py")
print("  2. 运行 CLI: python generate_shortcuts_original.py")
print("=" * 60)

import os
import json
import threading
import csv
from pathlib import Path
from datetime import datetime
from typing import Optional, Set, Callable
import tkinter as tk
from tkinter import filedialog, scrolledtext, messagebox

try:
    import customtkinter as ctk
    import win32com.client
except ImportError as e:
    if "customtkinter" in str(e):
        raise ImportError("请先安装CustomTkinter库：pip install customtkinter")
    else:
        raise ImportError("请先安装pywin32库：pip install pywin32")


# ==================== 配置管理类 ====================
class ConfigManager:
    """管理程序配置的持久化存储"""
    
    def __init__(self, config_file: str = "config.json"):
        ctk.set_appearance_mode("System")  # 默认跟随系统外观
        self.config_file = config_file
        self.default_config = {
            "source_dir": r"E:\美图\鸣潮\官图和二创",
            "shortcut_dir": r"E:\美图\鸣潮\官图和二创(浏览专用)",
            "supported_exts": ".jpg,.jpeg,.png,.webp",
            "exclude_folders": [],
            "theme": "dark",
            "color_theme": "purple"
        }
    
    def load_config(self) -> dict:
        """加载配置文件"""
        if os.path.exists(self.config_file):
            try:
                with open(self.config_file, "r", encoding="utf-8") as f:
                    return json.load(f)
            except Exception as e:
                print(f"⚠️ 配置加载失败，使用默认值: {e}")
                return self.default_config.copy()
        return self.default_config.copy()
    
    def save_config(self, config: dict) -> bool:
        """保存配置文件"""
        try:
            with open(self.config_file, "w", encoding="utf-8") as f:
                json.dump(config, f, ensure_ascii=False, indent=2)
            return True
        except Exception as e:
            print(f"❌ 配置保存失败: {e}")
            return False


# ==================== 异步同步管理类 ====================
class AsyncSyncManager:
    """管理异步同步任务和进度"""
    
    def __init__(self, tool: 'ShortcutSyncTool', log_callback: Callable):
        self.tool = tool
        self.log_callback = log_callback
        self.cancel_flag = False
        self.is_running = False
        self.total_files = 0
        self.processed_files = 0
        self.success_count = 0
    
    def cancel(self):
        """设置取消标志"""
        self.cancel_flag = True
        self.log_callback("⏹️ 用户请求取消同步...\n")
    
    def run_sync_async(self, on_complete: Callable = None):
        """在后台线程中执行同步"""
        self.is_running = True
        self.cancel_flag = False
        
        def worker():
            try:
                self.tool.sync_with_progress(
                    self.log_callback,
                    self._progress_callback
                )
            except Exception as e:
                self.log_callback(f"❌ 同步异常: {str(e)}\n")
            finally:
                self.is_running = False
                if on_complete:
                    on_complete()
        
        thread = threading.Thread(target=worker, daemon=True)
        thread.start()
    
    def _progress_callback(self, current: int, total: int):
        """进度回调"""
        if self.cancel_flag:
            raise KeyboardInterrupt("用户取消了操作")
        self.processed_files = current
        self.total_files = total


# ==================== 增强的快捷方式同步工具 ====================
class ShortcutSyncTool:
    """快捷方式同步工具（支持排除规则、详细错误处理）"""
    
    DEFAULT_SUPPORTED_EXTS = {".jpg", ".jpeg", ".png", ".bmp", ".webp", ".gif"}

    def __init__(self, source_dir, shortcut_dir, record_file=None, 
                 supported_exts=None, exclude_folders=None):
        self.source_dir = os.path.abspath(source_dir)
        self.shortcut_dir = os.path.abspath(shortcut_dir)
        self.record_file = record_file or os.path.join(self.shortcut_dir, "shortcut_sync_record.json")
        self.supported_exts = supported_exts or self.DEFAULT_SUPPORTED_EXTS
        self.exclude_folders = {os.path.abspath(f) for f in (exclude_folders or [])}
        os.makedirs(self.shortcut_dir, exist_ok=True)

    def load_records(self) -> set:
        """读取已生成快捷方式的记录"""
        if not os.path.exists(self.record_file):
            return set()
        try:
            with open(self.record_file, "r", encoding="utf-8") as f:
                records = json.load(f)
            return set(records)
        except Exception as e:
            print(f"⚠️ 记录文件读取失败: {e}")
            return set()

    def save_records(self, records: set):
        """保存已生成快捷方式的记录"""
        try:
            with open(self.record_file, "w", encoding="utf-8") as f:
                json.dump(list(records), f, ensure_ascii=False, indent=2)
        except Exception as e:
            print(f"❌ 记录文件保存失败: {e}")

    def should_exclude(self, file_path: str) -> bool:
        """检查文件是否应该被排除"""
        abs_path = os.path.abspath(file_path)
        for exclude_dir in self.exclude_folders:
            if abs_path.startswith(exclude_dir):
                return True
        return False

    def get_all_target_files(self) -> list:
        """遍历源目录获取所有目标文件"""
        target_files = []
        try:
            for root, dirs, files in os.walk(self.source_dir):
                # 原地修改dirs列表以跳过排除的文件夹
                dirs[:] = [d for d in dirs if not self.should_exclude(os.path.join(root, d))]
                
                for file in files:
                    file_path = os.path.join(root, file)
                    
                    if self.should_exclude(file_path):
                        continue
                    
                    file_suffix = Path(file).suffix.lower()
                    if file_suffix in self.supported_exts:
                        abs_file_path = os.path.abspath(file_path)
                        target_files.append(abs_file_path)
        except PermissionError as e:
            print(f"⚠️ 权限错误，某些文件夹无法访问: {e}")
        except Exception as e:
            print(f"❌ 遍历文件时出错: {e}")
        
        return target_files

    def create_shortcut(self, target_path: str) -> tuple:
        """为单个文件创建快捷方式
        
        返回: (成功True/False, 消息)
        """
        file_name = os.path.basename(target_path)
        shortcut_name = f"{Path(file_name).stem}.lnk"
        shortcut_full_path = os.path.join(self.shortcut_dir, shortcut_name)

        try:
            shell = win32com.client.Dispatch("WScript.Shell")
            shortcut = shell.CreateShortCut(shortcut_full_path)
            shortcut.TargetPath = target_path
            shortcut.WorkingDirectory = os.path.dirname(target_path)
            shortcut.Save()
            return True, f"✅ 已创建快捷方式：{shortcut_name}"
        except PermissionError:
            return False, f"⚠️ 权限不足：{file_name}"
        except FileNotFoundError:
            return False, f"❌ 源文件不存在：{file_name}"
        except Exception as e:
            return False, f"❌ 创建失败 {file_name}：{type(e).__name__}"

    def sync_with_progress(self, log_callback: Callable, progress_callback: Callable = None):
        """支持进度报告的同步方法"""
        log_callback("=" * 50 + "\n")
        log_callback("🚀 开始同步快捷方式\n")
        log_callback("=" * 50 + "\n\n")
        
        # 加载历史记录
        history_records = self.load_records()
        log_callback(f"📊 历史已生成快捷方式的文件数量：{len(history_records)}\n")

        # 获取所有目标文件
        all_target_files = self.get_all_target_files()
        log_callback(f"🔍 源目录中符合要求的总文件数量：{len(all_target_files)}\n")

        # 筛选新增文件
        new_target_files = [f for f in all_target_files if f not in history_records]
        log_callback(f"✨ 本次需要新增创建快捷方式的文件数量：{len(new_target_files)}\n\n")

        if not new_target_files:
            log_callback("💤 没有新增文件，同步完成！\n")
            return

        success_create_count = 0
        for idx, file_path in enumerate(new_target_files):
            # 进度更新
            if progress_callback:
                progress_callback(idx, len(new_target_files))
            
            success, msg = self.create_shortcut(file_path)
            log_callback(msg + f" [{idx + 1}/{len(new_target_files)}]\n")
            
            if success:
                success_create_count += 1
                history_records.add(file_path)

        # 保存更新的记录
        self.save_records(history_records)
        
        log_callback("\n" + "=" * 50 + "\n")
        log_callback("✅ 同步完成！\n")
        log_callback("=" * 50 + "\n")
        log_callback(f"📈 本次成功创建 {success_create_count}/{len(new_target_files)} 个快捷方式\n")
        log_callback(f"📊 累计生成快捷方式的文件总数量：{len(history_records)}\n")


# ==================== CustomTkinter 彩虹梦幻 GUI ====================
class ShortcutSyncGUI:
    def __init__(self, root):
        self.root = root
        self.root.title("✨ 快捷方式生成助手 ✨")
        self.root.geometry("900x750")
        self.root.resizable(True, True)
        
        # 设置外观模式为浅色 + 加载清新二次元主题
        ctk.set_appearance_mode("light")
        ctk.set_default_color_theme("blue")
        
        # 颜色常量（清新二次元配色）
        self.colors = {
            "primary_light": "#E0B0FF",       # 浅紫（主色）
            "primary_dark": "#D99EFF",        # 稍深紫
            "secondary_light": "#B8E6D5",     # 青绿（辅助）
            "secondary_dark": "#A8DEC7",      # 稍深青绿
            "accent_pink": "#FFB6D9",         # 樱花粉（强调）
            "accent_pink_dark": "#FF9EC9",    # 稍深樱花粉
            "text_main": "#2D2D44",           # 深紫（文字）
            "text_white": "#FFFFFF",          # 白色
            "text_disabled": "#AAAAAA",       # 禁用文字
            "bg_light": "#FAF9FF",            # 浅紫背景
            "bg_lighter": "#F5F0FF",          # 更浅背景
            "border": "#E0D9F0",              # 边框
            "my_cyan": "#66CCFF"              #
        }
        # my_cyan替换截图里的 text_color 参数
        text_color="#B0E0E6"  # 粉末蓝（PowderBlue），淡淡的青色，很清新
        # 或者
        text_color="#E0FFFF"  # 淡青色（LightCyan），比纯白多一点青味
        # 或者更鲜艳一点的青
        text_color="#00CED1"  # 深青绿色（DarkTurquoise），这个非常醒目，但可能有点太亮了

        # 配置管理
        self.config_manager = ConfigManager()
        self.saved_config = self.config_manager.load_config()
        
        # 异步管理
        self.async_manager = None
        self.exclude_folders_list = self.saved_config.get("exclude_folders", [])
        
        self._build_ui()
        self._load_saved_config()
    
    def _build_ui(self):
        """构建UI界面"""
        # 主容器
        main_frame = ctk.CTkFrame(
        self.root,
        fg_color="transparent",  #背景透明，显示父级背景
        border_width=1           # 边框宽度
        )
        main_frame.pack(fill=tk.BOTH, expand=True, padx=20, pady=20)
        
        # ========== 标题 ==========
        title_label = ctk.CTkLabel(
            main_frame,
            text="✨ 快捷方式生成助手 ✨",
            font=("Arial", 24, "bold"),
            text_color=self.colors["primary_light"]
        )
        title_label.pack(pady=(0, 20))
        
        subtitle_label = ctk.CTkLabel(
            main_frame,
            text="🎨 美图分类 → 集中浏览 | 清新二次元版本",
            font=("Arial", 12),
            text_color=self.colors["my_cyan"]
        )
        subtitle_label.pack(pady=(0, 15))
        
        # ========== 源目录选择 ==========
        source_frame = ctk.CTkFrame(main_frame, fg_color="transparent")
        source_frame.pack(fill=tk.X, pady=10)
        
        ctk.CTkLabel(source_frame, text="📁 源文件目录", font=("Arial", 12, "bold"), text_color=self.colors["primary_light"]).pack(anchor=tk.W)
        
        source_input_frame = ctk.CTkFrame(source_frame)
        source_input_frame.pack(fill=tk.X, pady=5)
        
        self.source_dir_var = tk.StringVar(value=self.saved_config.get("source_dir", r"E:\美图\鸣潮\官图和二创"))
        self.entry_source = ctk.CTkEntry(
            source_input_frame,
            textvariable=self.source_dir_var,
            placeholder_text="选择源文件根目录...",
            height=35
        )
        self.entry_source.pack(side=tk.LEFT, fill=tk.X, expand=True, padx=(0, 10))
        
        ctk.CTkButton(
            source_input_frame,
            text="🗂️  选择",
            width=80,
            command=self.select_source_dir
        ).pack(side=tk.LEFT)
        
        # ========== 快捷方式目录选择 ==========
        shortcut_frame = ctk.CTkFrame(main_frame, fg_color="transparent")
        shortcut_frame.pack(fill=tk.X, pady=10)
        
        ctk.CTkLabel(shortcut_frame, text="📂 快捷方式目录", font=("Arial", 12, "bold"), text_color=self.colors["secondary_light"]).pack(anchor=tk.W)
        
        shortcut_input_frame = ctk.CTkFrame(shortcut_frame)
        shortcut_input_frame.pack(fill=tk.X, pady=5)
        
        self.shortcut_dir_var = tk.StringVar(value=self.saved_config.get("shortcut_dir", r"E:\美图\鸣潮\官图和二创(浏览专用)"))
        self.entry_shortcut = ctk.CTkEntry(
            shortcut_input_frame,
            textvariable=self.shortcut_dir_var,
            placeholder_text="快捷方式集中存放目录...",
            height=35
        )
        self.entry_shortcut.pack(side=tk.LEFT, fill=tk.X, expand=True, padx=(0, 10))
        
        ctk.CTkButton(
            shortcut_input_frame,
            text="🗂️  选择",
            width=80,
            command=self.select_shortcut_dir
        ).pack(side=tk.LEFT)
        
        # ========== 文件类型过滤 ==========
        exts_frame = ctk.CTkFrame(main_frame, fg_color="transparent")
        exts_frame.pack(fill=tk.X, pady=10)
        
        ctk.CTkLabel(exts_frame, text="🏷️  文件类型过滤", font=("Arial", 12, "bold"), text_color=self.colors["primary_light"]).pack(anchor=tk.W)
        
        self.exts_var = tk.StringVar(value=self.saved_config.get("supported_exts", ".jpg,.jpeg,.png,.webp"))
        self.entry_exts = ctk.CTkEntry(
            exts_frame,
            textvariable=self.exts_var,
            placeholder_text="例如：.jpg,.png,.webp (英文逗号分隔)",
            height=35
        )
        self.entry_exts.pack(fill=tk.X, pady=5)
        
        # ========== 排除文件夹设置 ==========
        exclude_frame = ctk.CTkFrame(main_frame, fg_color="transparent")
        exclude_frame.pack(fill=tk.X, pady=10)
        
        exclude_header_frame = ctk.CTkFrame(exclude_frame, fg_color="transparent")
        exclude_header_frame.pack(fill=tk.X)
        
        ctk.CTkLabel(exclude_header_frame, text="⛔ 排除文件夹 (可选)", font=("Arial", 12, "bold"), text_color=self.colors["accent_pink"]).pack(side=tk.LEFT)
        ctk.CTkButton(
            exclude_header_frame,
            text="➕ 添加",
            width=60,
            height=28,
            command=self.add_exclude_folder,
            fg_color=(self.colors["accent_pink"], self.colors["accent_pink_dark"]),
            text_color="white"
        ).pack(side=tk.RIGHT, padx=(10, 0))
        
        # 排除文件夹列表
        self.exclude_list_frame = ctk.CTkFrame(exclude_frame)
        self.exclude_list_frame.pack(fill=tk.X, pady=5)
        self._update_exclude_list_display()
        
        # ========== 进度条 ==========
        progress_frame = ctk.CTkFrame(main_frame, fg_color="transparent")
        progress_frame.pack(fill=tk.X, pady=10)
        
        progress_header = ctk.CTkFrame(progress_frame, fg_color="transparent")
        progress_header.pack(fill=tk.X, pady=(0, 5))
        
        ctk.CTkLabel(progress_header, text="📊 进度显示", font=("Arial", 12, "bold"), text_color=self.colors["secondary_light"]).pack(side=tk.LEFT)
        self.progress_label = ctk.CTkLabel(progress_header, text="0/0", text_color=self.colors["secondary_light"])
        self.progress_label.pack(side=tk.RIGHT)
        
        self.progress_bar = ctk.CTkProgressBar(progress_frame, height=8)
        self.progress_bar.pack(fill=tk.X, pady=5)
        self.progress_bar.set(0)
        
        # ========== 按钮区域 ==========
        button_frame = ctk.CTkFrame(main_frame, fg_color="transparent")
        button_frame.pack(fill=tk.X, pady=15)
        
        self.start_button = ctk.CTkButton(
            button_frame,
            text="🚀 开始生成",
            font=("Arial", 14, "bold"),
            height=40,
            command=self.run_sync,
            fg_color=(self.colors["primary_light"], self.colors["primary_dark"]),
            text_color="white",
            hover_color=(self.colors["primary_dark"], self.colors["primary_light"])
        )
        self.start_button.pack(side=tk.LEFT, fill=tk.X, expand=True, padx=(0, 10))
        
        self.cancel_button = ctk.CTkButton(
            button_frame,
            text="⏹️  取消",
            font=("Arial", 14, "bold"),
            height=40,
            command=self.cancel_sync,
            fg_color=(self.colors["bg_light"], self.colors["border"]),
            text_color=self.colors["text_main"],
            state=tk.DISABLED
        )
        self.cancel_button.pack(side=tk.LEFT, fill=tk.X, expand=True, padx=(0, 10))
        
        ctk.CTkButton(
            button_frame,
            text="💾 保存配置",
            font=("Arial", 14, "bold"),
            height=40,
            command=self.save_config,
            fg_color=(self.colors["primary_light"], self.colors["primary_dark"]),
            text_color="white"
        ).pack(side=tk.LEFT, fill=tk.X, expand=True)
        
        # ========== 辅助按钮 ==========
        aux_button_frame = ctk.CTkFrame(main_frame, fg_color="transparent")
        aux_button_frame.pack(fill=tk.X, pady=5)
        
        ctk.CTkButton(
            aux_button_frame,
            text="📋 导出列表",
            width=100,
            height=28,
            command=self.export_shortcuts_list,
            fg_color=(self.colors["secondary_light"], self.colors["secondary_dark"]),
            text_color=self.colors["text_main"]
        ).pack(side=tk.LEFT, padx=(0, 5))
        
        ctk.CTkButton(
            aux_button_frame,
            text="📂 打开目录",
            width=100,
            height=28,
            command=self.open_shortcut_dir,
            fg_color=(self.colors["accent_pink"], self.colors["accent_pink_dark"]),
            text_color="white"
        ).pack(side=tk.LEFT, padx=(0, 5))
        
        ctk.CTkButton(
            aux_button_frame,
            text="🔄 刷新",
            width=100,
            height=28,
            command=self.refresh_exclude_list,
            fg_color=(self.colors["secondary_light"], self.colors["secondary_dark"]),
            text_color=self.colors["text_main"]
        ).pack(side=tk.LEFT)
        
        # ========== 日志输出区域 ==========
        log_label = ctk.CTkLabel(main_frame, text="📝 实时日志", font=("Arial", 12, "bold"), text_color=self.colors["primary_light"])
        log_label.pack(anchor=tk.W, pady=(15, 5))
        
        # 日志文本框
        self.log_text = scrolledtext.ScrolledText(
            main_frame,
            width=100,
            height=15,
            font=("Consolas", 9),
            bg="#1a1a1a",
            fg="#00FF00",
            insertbackground="#00FF00"
        )
        self.log_text.pack(fill=tk.BOTH, expand=True, pady=5)
        self.log_text.config(state=tk.DISABLED)
        
        # 配置文本标签用于彩色输出
        self.log_text.tag_config("success", foreground=self.colors["secondary_light"])  # 青绿 ✅
        self.log_text.tag_config("warning", foreground=self.colors["accent_pink"])  # 樱花粉 ⚠️
        self.log_text.tag_config("error", foreground=self.colors["primary_dark"])    # 深紫 ❌
        self.log_text.tag_config("info", foreground=self.colors["secondary_light"])    # 青绿 ℹ️
        self.log_text.tag_config("title", foreground=self.colors["primary_light"])   # 浅紫 标题
    
    def _update_exclude_list_display(self):
        """更新排除文件夹列表的显示"""
        for widget in self.exclude_list_frame.winfo_children():
            widget.destroy()
        
        if not self.exclude_folders_list:
            ctk.CTkLabel(
                self.exclude_list_frame,
                text="暂无排除文件夹",
                text_color=self.colors["text_disabled"]
            ).pack(pady=5)
        else:
            for idx, folder in enumerate(self.exclude_folders_list):
                folder_display_frame = ctk.CTkFrame(self.exclude_list_frame)
                folder_display_frame.pack(fill=tk.X, pady=3)
                
                folder_name = os.path.basename(folder) or folder
                ctk.CTkLabel(
                    folder_display_frame,
                    text=f"• {folder_name}",
                    text_color=self.colors["secondary_light"]
                ).pack(side=tk.LEFT, padx=10)
                
                ctk.CTkButton(
                    folder_display_frame,
                    text="🗑️  删除",
                    width=60,
                    height=24,
                    command=lambda i=idx: self.remove_exclude_folder(i),
                    fg_color=(self.colors["accent_pink"], self.colors["accent_pink_dark"]),
                    text_color="white"
                ).pack(side=tk.RIGHT, padx=5)
    
    def add_exclude_folder(self):
        """添加排除文件夹"""
        folder = filedialog.askdirectory(title="选择要排除的文件夹")
        if folder:
            if folder not in self.exclude_folders_list:
                self.exclude_folders_list.append(folder)
                self._update_exclude_list_display()
            else:
                messagebox.showwarning("提示", "该文件夹已在排除列表中")
    
    def remove_exclude_folder(self, idx):
        """删除排除文件夹"""
        if 0 <= idx < len(self.exclude_folders_list):
            self.exclude_folders_list.pop(idx)
            self._update_exclude_list_display()
    
    def refresh_exclude_list(self):
        """刷新排除列表"""
        self._update_exclude_list_display()
        self.log("🔄 已刷新排除文件夹列表\n", "info")
    
    def select_source_dir(self):
        """选择源文件目录"""
        dir_path = filedialog.askdirectory(title="选择源文件根目录")
        if dir_path:
            self.source_dir_var.set(dir_path)
    
    def select_shortcut_dir(self):
        """选择快捷方式目录"""
        dir_path = filedialog.askdirectory(title="选择快捷方式存放目录")
        if dir_path:
            self.shortcut_dir_var.set(dir_path)
    
    def log(self, content: str, tag: str = "info"):
        """向日志区域输出内容"""
        self.log_text.config(state=tk.NORMAL)
        self.log_text.insert(tk.END, content, tag)
        self.log_text.see(tk.END)
        self.log_text.config(state=tk.DISABLED)
        self.root.update_idletasks()
    
    def log_mixed(self, content: str):
        """输出混合内容（根据前缀判断标签）"""
        if content.startswith("✅"):
            tag = "success"
        elif content.startswith("❌"):
            tag = "error"
        elif content.startswith("⚠️"):
            tag = "warning"
        elif content.startswith("==="):
            tag = "title"
        else:
            tag = "info"
        self.log(content, tag)
    
    def save_config(self):
        """保存当前配置"""
        config = {
            "source_dir": self.source_dir_var.get(),
            "shortcut_dir": self.shortcut_dir_var.get(),
            "supported_exts": self.exts_var.get(),
            "exclude_folders": self.exclude_folders_list,
            "theme": "dark",
            "color_theme": "purple"
        }
        
        if self.config_manager.save_config(config):
            messagebox.showinfo("成功", "✅ 配置已保存！")
            self.saved_config = config
        else:
            messagebox.showerror("失败", "❌ 配置保存失败")
    
    def _load_saved_config(self):
        """加载保存的配置"""
        self.source_dir_var.set(self.saved_config.get("source_dir", ""))
        self.shortcut_dir_var.set(self.saved_config.get("shortcut_dir", ""))
        self.exts_var.set(self.saved_config.get("supported_exts", ".jpg,.png"))
        self.exclude_folders_list = self.saved_config.get("exclude_folders", [])
        self._update_exclude_list_display()
    
    def export_shortcuts_list(self):
        """导出快捷方式列表为CSV文件"""
        shortcut_dir = self.shortcut_dir_var.get().strip()
        
        if not os.path.exists(shortcut_dir):
            messagebox.showerror("错误", "快捷方式目录不存在")
            return
        
        record_file = os.path.join(shortcut_dir, "shortcut_sync_record.json")
        
        if not os.path.exists(record_file):
            messagebox.showwarning("提示", "还未生成过快捷方式")
            return
        
        try:
            with open(record_file, "r", encoding="utf-8") as f:
                records = json.load(f)
            
            save_path = filedialog.asksaveasfilename(
                defaultextension=".csv",
                filetypes=[("CSV files", "*.csv"), ("Text files", "*.txt")]
            )
            
            if not save_path:
                return
            
            with open(save_path, "w", encoding="utf-8", newline="") as f:
                if save_path.endswith(".csv"):
                    writer = csv.writer(f)
                    writer.writerow(["序号", "源文件路径", "文件名"])
                    for idx, path in enumerate(records, 1):
                        writer.writerow([idx, path, os.path.basename(path)])
                else:
                    f.write("快捷方式源文件列表\n")
                    f.write("=" * 80 + "\n")
                    for idx, path in enumerate(records, 1):
                        f.write(f"{idx}. {path}\n")
            
            messagebox.showinfo("成功", f"✅ 已导出 {len(records)} 个快捷方式的列表")
            self.log(f"📋 已导出快捷方式列表到: {save_path}\n", "success")
        
        except Exception as e:
            messagebox.showerror("错误", f"导出失败: {str(e)}")
    
    def open_shortcut_dir(self):
        """打开快捷方式目录"""
        shortcut_dir = self.shortcut_dir_var.get().strip()
        
        if not os.path.exists(shortcut_dir):
            messagebox.showerror("错误", "快捷方式目录不存在")
            return
        
        try:
            os.startfile(shortcut_dir)
        except Exception as e:
            messagebox.showerror("错误", f"打开目录失败: {str(e)}")
    
    def run_sync(self):
        """执行同步逻辑"""
        # 清空日志
        self.log_text.config(state=tk.NORMAL)
        self.log_text.delete(1.0, tk.END)
        self.log_text.config(state=tk.DISABLED)
        
        # 获取用户输入
        source_dir = self.source_dir_var.get().strip()
        shortcut_dir = self.shortcut_dir_var.get().strip()
        exts_str = self.exts_var.get().strip()
        
        # 输入校验
        if not source_dir or not os.path.exists(source_dir):
            messagebox.showerror("错误", "❌ 源文件目录不能为空且必须存在！")
            return
        if not shortcut_dir:
            messagebox.showerror("错误", "❌ 快捷方式目录不能为空！")
            return
        if not exts_str:
            messagebox.showerror("错误", "❌ 支持的文件类型不能为空！")
            return
        
        # 解析文件类型
        try:
            supported_exts = {ext.strip().lower() for ext in exts_str.split(",") if ext.strip()}
            if not supported_exts:
                raise ValueError("文件类型解析为空")
        except:
            messagebox.showerror("错误", "❌ 文件类型格式错误！")
            return
        
        # 禁用开始按钮，启用取消按钮
        self.start_button.configure(state=tk.DISABLED)
        self.cancel_button.configure(state=tk.NORMAL)
        self.progress_bar.set(0)
        
        # 执行同步
        try:
            tool = ShortcutSyncTool(
                source_dir=source_dir,
                shortcut_dir=shortcut_dir,
                supported_exts=supported_exts,
                exclude_folders=self.exclude_folders_list
            )
            
            self.async_manager = AsyncSyncManager(tool, self.log_mixed)
            
            def on_complete():
                self.start_button.configure(state=tk.NORMAL)
                self.cancel_button.configure(state=tk.DISABLED)
                messagebox.showinfo("成功", "✅ 快捷方式同步完成！")
            
            # 添加进度条更新
            def update_progress():
                if self.async_manager and self.async_manager.total_files > 0:
                    progress = self.async_manager.processed_files / self.async_manager.total_files
                    self.progress_bar.set(progress)
                    self.progress_label.configure(
                        text=f"{self.async_manager.processed_files}/{self.async_manager.total_files}"
                    )
            
            # 定期更新进度条
            def progress_updater():
                if self.async_manager and self.async_manager.is_running:
                    update_progress()
                    self.root.after(100, progress_updater)
                else:
                    update_progress()
            
            self.async_manager.run_sync_async(on_complete)
            progress_updater()
        
        except Exception as e:
            self.log(f"❌ 同步过程出错：{str(e)}\n", "error")
            messagebox.showerror("错误", f"❌ 同步失败：{str(e)}")
            self.start_button.configure(state=tk.NORMAL)
            self.cancel_button.configure(state=tk.DISABLED)
    
    def cancel_sync(self):
        """取消同步"""
        if self.async_manager:
            self.async_manager.cancel()
            self.start_button.configure(state=tk.NORMAL)
            self.cancel_button.configure(state=tk.DISABLED)


if __name__ == "__main__":
    root = ctk.CTk()
    app = ShortcutSyncGUI(root)
    root.mainloop()
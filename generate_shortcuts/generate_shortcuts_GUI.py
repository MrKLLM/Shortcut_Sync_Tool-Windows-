import os
import json
from pathlib import Path
import tkinter as tk
from tkinter import filedialog, scrolledtext, messagebox
try:
    import win32com.client
except ImportError:
    raise ImportError("请先安装pywin32库：pip install pywin32")

class ShortcutSyncTool:
    """原有核心逻辑（未修改）"""
    DEFAULT_SUPPORTED_EXTS = {".jpg", ".jpeg", ".png", ".bmp", ".webp", ".gif"}

    def __init__(self, source_dir, shortcut_dir, record_file=None, supported_exts=None):
        self.source_dir = os.path.abspath(source_dir)
        self.shortcut_dir = os.path.abspath(shortcut_dir)
        self.record_file = record_file or os.path.join(self.shortcut_dir, "shortcut_sync_record.json")
        self.supported_exts = supported_exts or self.DEFAULT_SUPPORTED_EXTS
        os.makedirs(self.shortcut_dir, exist_ok=True)

    def load_records(self):
        if not os.path.exists(self.record_file):
            return set()
        try:
            with open(self.record_file, "r", encoding="utf-8") as f:
                records = json.load(f)
            return set(records)
        except Exception as e:
            return set()

    def save_records(self, records):
        with open(self.record_file, "w", encoding="utf-8") as f:
            json.dump(list(records), f, ensure_ascii=False, indent=2)

    def get_all_target_files(self):
        target_files = []
        for root, _, files in os.walk(self.source_dir):
            for file in files:
                file_suffix = Path(file).suffix.lower()
                if file_suffix in self.supported_exts:
                    abs_file_path = os.path.abspath(os.path.join(root, file))
                    target_files.append(abs_file_path)
        return target_files

    def create_shortcut(self, target_path):
        file_name = os.path.basename(target_path)
        shortcut_name = f"{Path(file_name).stem}.lnk"
        shortcut_full_path = os.path.join(self.shortcut_dir, shortcut_name)
        try:
            shell = win32com.client.Dispatch("WScript.Shell")
            shortcut = shell.CreateShortCut(shortcut_full_path)
            shortcut.TargetPath = target_path
            shortcut.WorkingDirectory = os.path.dirname(target_path)
            shortcut.Save()
            return f"✅ 已创建快捷方式：{shortcut_full_path}"
        except Exception as e:
            return f"❌ 创建快捷方式失败 {target_path}：{e}"

    def sync(self, log_callback):
        """新增log_callback参数，用于向界面输出日志"""
        log_callback("===== 开始同步 =====\n")
        history_records = self.load_records()
        log_callback(f"历史已生成快捷方式的文件数量：{len(history_records)}\n")

        all_target_files = self.get_all_target_files()
        log_callback(f"源目录中符合要求的总文件数量：{len(all_target_files)}\n")

        new_target_files = [file_path for file_path in all_target_files if file_path not in history_records]
        log_callback(f"本次需要新增创建快捷方式的文件数量：{len(new_target_files)}\n")

        if not new_target_files:
            log_callback("没有新增文件，同步完成！\n")
            return

        success_create_count = 0
        for file_path in new_target_files:
            res = self.create_shortcut(file_path)
            log_callback(res + "\n")
            if "✅" in res:
                success_create_count += 1
                history_records.add(file_path)

        self.save_records(history_records)
        log_callback(f"\n===== 同步完成 =====\n")
        log_callback(f"成功创建 {success_create_count}/{len(new_target_files)} 个快捷方式\n")
        log_callback(f"累计生成快捷方式的文件总数量：{len(history_records)}\n")

class ShortcutSyncGUI:
    def __init__(self, root):
        self.root = root
        self.root.title("快捷方式同步工具")
        self.root.geometry("800x600")  # 窗口大小

        # ========== 源目录选择区域 ==========
        frame_source = tk.Frame(root)
        frame_source.pack(pady=10, padx=20, fill=tk.X)
        tk.Label(frame_source, text="源文件目录：", width=10).pack(side=tk.LEFT)
        self.source_dir_var = tk.StringVar(value=r"E:\美图\鸣潮\官图和二创")
        self.entry_source = tk.Entry(frame_source, textvariable=self.source_dir_var, width=60)
        self.entry_source.pack(side=tk.LEFT, padx=5)
        tk.Button(frame_source, text="选择文件夹", command=self.select_source_dir).pack(side=tk.LEFT)

        # ========== 快捷方式目录选择区域 ==========
        frame_shortcut = tk.Frame(root)
        frame_shortcut.pack(pady=10, padx=20, fill=tk.X)
        tk.Label(frame_shortcut, text="快捷方式目录：", width=12).pack(side=tk.LEFT)
        self.shortcut_dir_var = tk.StringVar(value=r"E:\美图\鸣潮\官图和二创(浏览专用)")
        self.entry_shortcut = tk.Entry(frame_shortcut, textvariable=self.shortcut_dir_var, width=60)
        self.entry_shortcut.pack(side=tk.LEFT, padx=5)
        tk.Button(frame_shortcut, text="选择文件夹", command=self.select_shortcut_dir).pack(side=tk.LEFT)

        # ========== 支持的文件类型区域 ==========
        frame_exts = tk.Frame(root)
        frame_exts.pack(pady=10, padx=20, fill=tk.X)
        tk.Label(frame_exts, text="支持的文件类型：", width=13).pack(side=tk.LEFT)
        self.exts_var = tk.StringVar(value=".jpg,.jpeg,.png")
        self.entry_exts = tk.Entry(frame_exts, textvariable=self.exts_var, width=60)
        self.entry_exts.pack(side=tk.LEFT, padx=5)
        tk.Label(frame_exts, text="（示例：.jpg,.png,.webp，英文逗号分隔）").pack(side=tk.LEFT)

        # ========== 运行按钮 ==========
        tk.Button(root, text="开始同步快捷方式", command=self.run_sync, bg="#4CAF50", fg="white", font=("Arial", 12)).pack(pady=10)

        # ========== 日志输出区域 ==========
        frame_log = tk.Frame(root)
        frame_log.pack(pady=10, padx=20, fill=tk.BOTH, expand=True)
        tk.Label(frame_log, text="运行日志：").pack(anchor=tk.W)
        self.log_text = scrolledtext.ScrolledText(frame_log, width=90, height=20, font=("Consolas", 10))
        self.log_text.pack(fill=tk.BOTH, expand=True)
        self.log_text.config(state=tk.DISABLED)  # 设为只读

    def select_source_dir(self):
        """选择源文件目录"""
        dir_path = filedialog.askdirectory(title="选择源文件根目录")
        if dir_path:
            self.source_dir_var.set(dir_path)

    def select_shortcut_dir(self):
        """选择快捷方式存放目录"""
        dir_path = filedialog.askdirectory(title="选择快捷方式存放目录")
        if dir_path:
            self.shortcut_dir_var.set(dir_path)

    def log(self, content):
        """向日志区域输出内容"""
        self.log_text.config(state=tk.NORMAL)
        self.log_text.insert(tk.END, content)
        self.log_text.see(tk.END)  # 自动滚动到最后一行
        self.log_text.config(state=tk.DISABLED)
        self.root.update_idletasks()  # 实时刷新界面

    def run_sync(self):
        """执行同步逻辑"""
        # 清空原有日志
        self.log_text.config(state=tk.NORMAL)
        self.log_text.delete(1.0, tk.END)
        self.log_text.config(state=tk.DISABLED)

        # 获取用户输入
        source_dir = self.source_dir_var.get().strip()
        shortcut_dir = self.shortcut_dir_var.get().strip()
        exts_str = self.exts_var.get().strip()

        # 输入校验
        if not source_dir or not os.path.exists(source_dir):
            messagebox.showerror("错误", "源文件目录不能为空且必须存在！")
            return
        if not shortcut_dir:
            messagebox.showerror("错误", "快捷方式目录不能为空！")
            return
        if not exts_str:
            messagebox.showerror("错误", "支持的文件类型不能为空！")
            return

        # 解析文件类型（转小写、去空格、去重）
        try:
            supported_exts = {ext.strip().lower() for ext in exts_str.split(",") if ext.strip()}
            if not supported_exts:
                raise ValueError("文件类型解析为空")
        except:
            messagebox.showerror("错误", "文件类型格式错误！请按示例格式输入（如：.jpg,.png）")
            return

        # 执行同步
        try:
            tool = ShortcutSyncTool(
                source_dir=source_dir,
                shortcut_dir=shortcut_dir,
                supported_exts=supported_exts
            )
            tool.sync(self.log)
            messagebox.showinfo("成功", "快捷方式同步完成！")
        except Exception as e:
            self.log(f"❌ 同步过程出错：{str(e)}\n")
            messagebox.showerror("错误", f"同步失败：{str(e)}")

if __name__ == "__main__":
    root = tk.Tk()
    app = ShortcutSyncGUI(root)
    root.mainloop()
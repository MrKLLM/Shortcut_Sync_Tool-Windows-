import os
import json
from pathlib import Path
try:
    import win32com.client
except ImportError:
    raise ImportError("请先安装pywin32库：pip install pywin32")

class ShortcutSyncTool:
    """
    通用快捷方式同步工具（Windows）
    核心功能：仅为新增文件创建快捷方式，自动跳过已生成的文件，无重复创建、无弹窗覆盖
    适配场景：分散分类存储的文件，需集中创建快捷方式统一浏览
    """
    # 默认支持的文件类型（可根据需求自定义扩展）
    DEFAULT_SUPPORTED_EXTS = {".jpg", ".jpeg", ".png", ".bmp", ".webp", ".gif"}

    def __init__(self, source_dir, shortcut_dir, record_file=None, supported_exts=None):
        """
        初始化快捷方式同步工具
        :param source_dir: 源文件根目录（按分类存放的所有文件/子文件夹都在此目录）
        :param shortcut_dir: 快捷方式集中存放目录（工具自动创建，无需手动建）
        :param record_file: 已生成快捷方式的记录文件路径（默认在快捷方式目录下）
        :param supported_exts: 需要处理的文件后缀集合（小写，不传则用默认图片格式）
        """
        # 统一转为绝对路径，避免相对路径导致的识别错误
        self.source_dir = os.path.abspath(source_dir)
        self.shortcut_dir = os.path.abspath(shortcut_dir)
        # 记录文件默认存放在快捷方式目录，无需手动指定
        self.record_file = record_file or os.path.join(self.shortcut_dir, "shortcut_sync_record.json")
        # 自定义支持的文件类型，无则用默认
        self.supported_exts = supported_exts or self.DEFAULT_SUPPORTED_EXTS
        # 确保快捷方式目录存在
        os.makedirs(self.shortcut_dir, exist_ok=True)

    def load_records(self):
        """读取记录文件，返回已生成快捷方式的文件绝对路径集合（集合查询效率更高）"""
        if not os.path.exists(self.record_file):
            # 记录文件不存在则返回空集合，首次运行即为此状态
            return set()
        try:
            with open(self.record_file, "r", encoding="utf-8") as f:
                records = json.load(f)
            # 转集合，实现O(1)时间复杂度的存在性判断
            return set(records)
        except Exception as e:
            print(f"读取记录文件失败，将重新开始记录：{e}")
            return set()

    def save_records(self, records):
        """将已生成快捷方式的文件路径保存到记录文件，持久化记录"""
        with open(self.record_file, "w", encoding="utf-8") as f:
            # JSON不支持集合，转为列表保存，格式化输出便于手动查看
            json.dump(list(records), f, ensure_ascii=False, indent=2)

    def get_all_target_files(self):
        """遍历源目录及其所有子文件夹，获取所有支持格式的文件绝对路径"""
        target_files = []
        for root, _, files in os.walk(self.source_dir):
            for file in files:
                # 获取文件后缀并转小写，避免格式大小写问题（如JPG/PNG）
                file_suffix = Path(file).suffix.lower()
                if file_suffix in self.supported_exts:
                    # 拼接绝对路径作为文件的唯一标识
                    abs_file_path = os.path.abspath(os.path.join(root, file))
                    target_files.append(abs_file_path)
        return target_files

    def create_shortcut(self, target_path):
        """
        为单个文件创建Windows快捷方式（.lnk）
        特性：无弹窗自动覆盖同名快捷方式，基于原文件路径创建，不修改源文件
        :param target_path: 源文件的绝对路径
        :return: 创建成功返回True，失败返回False
        """
        # 基于源文件原名创建快捷方式，无额外字符处理
        file_name = os.path.basename(target_path)
        shortcut_name = f"{Path(file_name).stem}.lnk"
        shortcut_full_path = os.path.join(self.shortcut_dir, shortcut_name)

        try:
            # 调用Windows系统API创建快捷方式
            shell = win32com.client.Dispatch("WScript.Shell")
            shortcut = shell.CreateShortCut(shortcut_full_path)
            shortcut.TargetPath = target_path  # 快捷方式指向的源文件路径
            shortcut.WorkingDirectory = os.path.dirname(target_path)  # 源文件所在目录
            shortcut.Save()  # 保存快捷方式
            print(f"已创建快捷方式：{shortcut_full_path}")
            return True
        except Exception as e:
            print(f"创建快捷方式失败 {target_path}：{e}")
            return False

    def sync(self):
        """工具核心同步方法：仅为新增文件创建快捷方式，跳过已生成的文件"""
        # 1. 加载历史记录，获取已生成过快捷方式的文件路径
        history_records = self.load_records()
        print(f"历史已生成快捷方式的文件数量：{len(history_records)}")

        # 2. 遍历源目录，获取所有支持格式的文件路径
        all_target_files = self.get_all_target_files()
        print(f"源目录中符合要求的总文件数量：{len(all_target_files)}")

        # 3. 筛选新增文件（路径不在历史记录中，即为本次需要处理的文件）
        new_target_files = [file_path for file_path in all_target_files if file_path not in history_records]
        print(f"本次需要新增创建快捷方式的文件数量：{len(new_target_files)}")

        # 无新增文件则直接结束同步
        if not new_target_files:
            print("没有新增文件，同步完成！")
            return

        # 4. 为所有新增文件创建快捷方式，实时更新历史记录
        success_create_count = 0
        for file_path in new_target_files:
            if self.create_shortcut(file_path):
                success_create_count += 1
                history_records.add(file_path)  # 仅成功创建后才记录，避免无效记录

        # 5. 保存更新后的历史记录，供下次运行使用
        self.save_records(history_records)

        # 6. 输出本次同步统计结果
        print(f"\n同步完成：成功创建 {success_create_count}/{len(new_target_files)} 个快捷方式")
        print(f"累计生成快捷方式的文件总数量：{len(history_records)}")

def main():
    """
    工具运行示例：仅需修改以下配置项即可使用
    配置说明：源目录、快捷方式目录、需要处理的文件类型
    """
    # ===================== 自定义配置（根据你的实际路径修改！） =====================
    SOURCE_DIR = r"E:\美图\鸣潮\官图和二创"          # 你的源文件根目录（按角色分类的子文件夹在此目录）
    SHORTCUT_DIR = r"E:\美图\鸣潮\官图和二创(浏览专用)" # 快捷方式集中存放的浏览目录
    SUPPORTED_EXTS = {".jpg", ".jpeg", ".png"} # 你需要处理的文件格式（小写，可自行扩展）
    # ==============================================================================

    # 初始化工具实例并执行同步
    shortcut_tool = ShortcutSyncTool(
        source_dir=SOURCE_DIR,
        shortcut_dir=SHORTCUT_DIR,
        supported_exts=SUPPORTED_EXTS
    )
    shortcut_tool.sync()

if __name__ == "__main__":
    # 直接运行脚本即执行主逻辑
    main()
#[ 中文版](README_cn.md)

# Shortcut Sync Tool (Windows)

<div align="center">

✨ **Fresh Anime-Inspired UI with Soft Pastels!** ✨  
*Upgraded to CustomTkinter with async processing & elegant design*  
*Soft Purple • Cherry Pink • Mint Green*

[中文说明](CHANGELOG_RAINBOW.md) | [English Guide](#features)

</div>

---

## 🎨 What's New in v2.0?

The GUI version has been completely redesigned with **fresh anime-inspired aesthetics** and **powerful new features**:

- 🎈 **Soft Pastel Color Scheme** - Elegant purple, cherry pink, and mint green palette
- ⚡ **Async Processing** - Non-blocking UI with real-time progress tracking
- 🎯 **Advanced Controls** - Cancel button, folder exclusion rules, config persistence
- 📋 **Export Features** - Generate CSV/TXT reports of your shortcuts
- 💾 **Smart Configuration** - Auto-save your preferences for next time
- 🎨 **Enhanced Feedback** - Clean logs with gentle color coding (mint green✅ pink⚠️ purple❌)

---

## 📥 Download & Installation

### 🎯 Method 1: Run .exe Directly (Recommended! No Installation Required) ✨

The simplest way — **no need to install Python or any dependencies!**

1. **Download the Executable**  
   Find `QuickShortcutGenerator.exe` in the project root, or [click here to download](QuickShortcutGenerator.exe)

2. **Double-Click to Run**  
   Simply double-click `QuickShortcutGenerator.exe` to launch the application

3. **First Use**  
   - Program automatically generates `config.json` configuration file
   - Fill in the parameters and start using
   - **No dependencies needed!**

---

### 🛠️ Method 2: Run from Source Code (Requires Python Environment)

If you want to run from source code or make modifications:

1. **Install Python** (Python 3.9+ recommended)  
   - Download: [Python Official Website](https://www.python.org/downloads/)
   - ⚠️ **Important**: Check "Add Python to PATH" during installation

2. **Install Dependencies**
   ```bash
   cd generate_shortcuts
   pip install -r requirements.txt
   ```

3. **Run the Application**
   ```bash
   python generate_shortcuts_GUI.py  # Fresh anime-inspired version!
   ```

---

## ⚡ Quick Start

### Using the .exe Executable (Fastest)

```
1. Double-click QuickShortcutGenerator.exe
2. Enter source directory and shortcut directory
3. Click "🚀 开始生成" (Start)
```

### Running from Source Code

```bash
python generate_shortcuts/generate_shortcuts_GUI.py
```

---

**Get Started:**
```bash
pip install -r generate_shortcuts/requirements.txt
python generate_shortcuts/generate_shortcuts_GUI.py  # Fresh anime-inspired version!
```

---

A lightweight tool for batch creating Windows shortcuts. It only generates shortcuts for newly added files (automatically skips already processed files, no duplicate creation, no pop-up overwrite prompts). Ideal for centrally managing shortcuts of scattered files (e.g., images, documents) for unified browsing.

## Development Motivation

I have a habit of collecting beautiful images. For easy management, I once created subfolders to classify images by character, but this made it impossible to browse all images uniformly, and I tended to choose wallpapers only from the ones I saw frequently. Therefore, I developed this script to generate shortcuts for images in a specified directory and its subfolders, and aggregate all shortcuts into another designated folder for centralized viewing.

## Features

- 🚀 **Incremental Sync**: Only create shortcuts for new files, skip existing ones to avoid duplicates
- 📁 **Path Compatibility**: Automatically handle absolute paths to avoid recognition errors from relative paths
- 🎨 **Custom Extensions**: Support custom file types (default supports common image formats)
- 🖥️ **Dual Version Support**: Command-line version and GUI version available for different usage habits
- 📝 **Persistent Records**: Generate a record file for incremental sync on subsequent runs

## Prerequisites

### 1. Install Python

The tool is developed based on Python (Python 3.8+ is recommended):

- **Download Link**: [Python Official Download](https://www.python.org/downloads/)
- **Installation Note**: Check "Add Python to PATH" (otherwise Python cannot be called in the command line)

### 2. Install Required Libraries

This library is used to call Windows system APIs to create shortcuts. Open Command Prompt/Terminal and run:

```bash
pip install -r generate_shortcuts/requirements.txt
```

Or manually install:
```bash
pip install pywin32>=306
pip install customtkinter>=5.2  # For GUI version
```

## Usage

### Method 1: GUI Version (Recommended, Easier to Operate) ✨

**Fresh anime-inspired design with elegant pastel colors!**  
*Soft Purple • Cherry Pink • Mint Green*

1. **Download** the project files and locate `generate_shortcuts_GUI.py`
2. **Double-click** to run the file (or execute `python generate_shortcuts_GUI.py` in the command line)
3. **Interface Configuration**:
   - **Source Directory**: Select the root directory of the original files (supports subfolder traversal)
   - **Shortcut Directory**: Select the directory for centralized storage of shortcuts (the tool will create this directory automatically)
   - **Supported File Types**: Enter the file extensions to process (separated by commas, e.g., `.jpg,.png,.webp`)
   - **Exclude Folders** *(New!)*: Add folders to skip during processing
4. Click **"🚀 开始生成"** and watch the progress bar and color-coded logs
5. **Advanced options**: Save config, export list, open directory

👉 **[Full GUI Documentation](generate_shortcuts/CHANGELOG_RAINBOW.md)**

### Method 2: Command-Line Version

The original CLI version remains unchanged:

1. Open `generate_shortcuts_original.py` and modify the parameters in the "Custom Configuration" section:

```python
# === Custom Configuration ===
SOURCE_DIR = r"E:\美图\鸣潮\官图和二创"          # Your source file root directory
SHORTCUT_DIR = r"E:\美图\鸣潮\官图和二创(浏览专用)" # Shortcut storage directory
SUPPORTED_EXTS = {".jpg", ".jpeg", ".png"}    # File formats to process
```

2. Save the file, then double-click to run it, or execute in the command line:

```bash
python generate_shortcuts_original.py
```

## Custom Configuration Description

| Configuration Item       | Description                                                                                                            |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| **Source Directory**     | Root directory of original files; the tool traverses all subfolders for specified file types                           |
| **Shortcut Directory**   | Directory for centralized storage of shortcuts (automatically created if not exists)                                   |
| **Supported File Types** | Only process files with specified extensions (lowercase); default supports `.jpg`/`.jpeg`/`.png`/`.bmp`/`.webp`/`.gif` |

## Advanced Features (GUI v2.0+)

| Feature | Description |
|---------|-------------|
| **🔄 Exclude Folders** | Skip specific subfolders during scanning |
| **💾 Save Configuration** | Automatically remember your settings for next run |
| **📊 Progress Bar** | Real-time display of processing progress |
| **⏹️ Cancel Button** | Stop processing at any time |
| **📋 Export List** | Generate CSV/TXT reports of created shortcuts |
| **📂 Open Directory** | Quick access to shortcut storage folder |
| **🎨 Color-Coded Logs** | Mint Green✅ / Cherry Pink⚠️ / Deep Purple❌ |

## 🎨 Fresh Anime-Inspired Color Palette

The GUI features a soft, gentle color scheme perfect for extended use:

| Color | Hex Code | Usage | Description |
|-------|----------|-------|-------------|
| **Soft Purple** | `#E0B0FF` | Primary | Titles, buttons, highlight labels |
| **Cherry Pink** | `#FFB6D9` | Accent | Warnings, delete actions, special buttons |
| **Mint Green** | `#B8E6D5` | Secondary | Shortcut directory, progress info |
| **Deep Purple** | `#2D2D44` | Text | Main content text |
| **Light Purple** | `#F5F0FF` | Background | Soft background in light mode |

## Notes

- ✅ **Only supports Windows** (relies on Windows API, not compatible with macOS/Linux)
- ✅ **Avoid special characters** (e.g., full-width Chinese symbols, emoji) in the path of source/shortcut directories
- ⚠️ **Do not manually delete** `shortcut_sync_record.json` (stored in the shortcut directory) — deletion will cause duplicate shortcut creation
- 💡 **GUI Configuration**: User preferences are saved to `config.json` (not tracked in Git for privacy)

---

## 📋 Changelog

### v2.0.0 - Rainbow Dream Edition (Now Available as .exe!)

#### 🎉 Complete Redesign
- ✨ CustomTkinter framework + dark theme
- 🌈 Fresh anime-inspired palette (Soft Purple, Cherry Pink, Mint Green)
- 💫 Rounded buttons, shadow effects, friendly UI design

#### 🚀 Core Features Enhanced
- **Async Processing** - Non-blocking UI with real-time updates
- **Progress Bar** - Shows processed files / total files count
- **Task Control** - Cancel ongoing sync at any time
- **Config Persistence** - Auto-save settings for next use
- **Exclusion Rules** - Skip specific folders during processing

#### 📋 Advanced Functions
- **Export Reports** - Generate CSV/TXT lists of shortcuts
- **Quick Access** - Open shortcut directory with one click
- **Smart Tracking** - Automatically detect new files, avoid duplicates
- **Error Handling** - Detailed messages for permissions, missing files, etc.
- **Color-Coded Logs** - Mint Green✅ / Cherry Pink⚠️ / Deep Purple❌

#### 📦 New Additions
- **🎯 Executable File** - No Python needed, double-click to run!
- Pillow image processing library support

---

### v1.0.1 - Original Version (Still Available)

- Command-line version updates
- Backward compatibility maintained

---

## 📌 Version Information

| Item | Description |
|------|-------------|
| **GUI Version** | Rainbow Dream Edition v2.0.0 |
| **Original Version** | Command-line v1.0.1 |
| **Supported OS** | Windows only (requires COM API) |
| **Executable** | QuickShortcutGenerator.exe (v2.0.0) |

---

## 🤝 Feedback & Support

Found a bug or have a suggestion? Feel free to open an issue or contact us.

**💝 Thank you for using! Enjoy creating your shortcuts! ✨**

#[ 中文版](README_cn.md)

# Shortcut Sync Tool (Windows)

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

### 2. Install pywin32 Library

This library is used to call Windows system APIs to create shortcuts. Open Command Prompt/Terminal and run:

```bash
pip install pywin32
```

## Usage

### Method 1: GUI Version (Recommended, Easier to Operate)

1. **Download** the project files and locate `generate_shortcuts_GUI.py`
2. **Double-click** to run the file (or Right-click the the file, select **Open with**, then choose Python.) (or execute `python generate_shortcuts_GUI.py` in the command line)
3. **Interface Configuration**:
   - **Source Directory**: Select the root directory of the original files (supports subfolder traversal)
   - **Shortcut Directory**: Select the directory for centralized storage of shortcuts (the tool will create this directory automatically)
   - **Supported File Types**: Enter the file extensions to process (separated by commas, e.g., `.jpg,.png,.webp`)
4. Click **"Start Sync Shortcuts"** and wait for the log output to complete

### Method 2: Command-Line Version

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

## Notes

- ✅ **Only supports Windows** (relies on Windows API, not compatible with macOS/Linux)
- ✅ **Avoid special characters** (e.g., full-width Chinese symbols, emoji) in the path of source/shortcut directories
- ⚠️ **Do not manually delete** `shortcut_sync_record.json` (stored in the shortcut directory) — deletion will cause duplicate shortcut creation

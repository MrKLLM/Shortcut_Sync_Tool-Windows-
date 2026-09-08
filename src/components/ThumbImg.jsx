import React, { useEffect, useState } from 'react';
import { api } from '../api.js';

/**
 * 缩略图图片：先请求服务端缩略图（≤480px JPEG），404（还没建好 / 格式解不了）就回退原图。
 * 智能视图、查重网格共用；看图器因为要带宽高占位逻辑，用的是自己的内联写法。
 *
 * @param {Object} props
 * @param {string} props.path 文件完整路径
 * @param {string} [props.alt] alt 文本
 * @param {string} [props.title] title
 * @param {number} [props.version] 变化时强制重取（缩略图建完一轮后 +1）
 * @param {Object} [props.rest] 其余属性透传给 img
 * @returns {JSX.Element}
 */
export default function ThumbImg({ path, alt, title, version = 0, ...rest }) {
  const [broke, setBroke] = useState(false);

  // 换了文件要重置回缩略图态
  useEffect(() => { setBroke(false); }, [path]);

  const src = broke
    ? `/api/file?path=${encodeURIComponent(path)}`
    : `${api.thumbUrl(path)}${version ? `&v=${version}` : ''}`;

  return (
    <img
      src={src}
      alt={alt || ''}
      title={title}
      loading="lazy"
      decoding="async"
      onError={() => setBroke(true)}
      {...rest}
    />
  );
}

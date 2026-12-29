// Canvas is a presentation surface, not a cryptographic protection boundary.
// Never attach the rendered page to an <img>, object URL, or download link.
export class CanvasPage {
  constructor(canvas, decode = (blob) => createImageBitmap(blob)) {
    this.canvas = canvas;
    this.decode = decode;
    this.generation = 0;
  }

  clear() {
    this.generation++;
    // Resetting dimensions clears pixels and releases the backing store.
    this.canvas.width = 0;
    this.canvas.height = 0;
    this.canvas.hidden = true;
    this.canvas.setAttribute('aria-label', '보호된 문서 페이지');
  }

  async draw(blob, label, isCurrent = () => true) {
    const generation = ++this.generation;
    const bitmap = await this.decode(blob);
    try {
      if (generation !== this.generation || !isCurrent()) return false;
      if (bitmap.width < 1 || bitmap.height < 1 || Math.max(bitmap.width, bitmap.height) > 1600) {
        throw new Error('페이지 크기가 올바르지 않습니다.');
      }
      const context = this.canvas.getContext('2d', { alpha: false });
      if (!context) throw new Error('이 브라우저에서는 Canvas 뷰어를 사용할 수 없습니다.');
      this.canvas.width = bitmap.width;
      this.canvas.height = bitmap.height;
      context.drawImage(bitmap, 0, 0);
      this.canvas.setAttribute('aria-label', label);
      this.canvas.hidden = false;
      return true;
    } catch (error) {
      this.clear();
      throw error;
    } finally {
      bitmap.close();
    }
  }
}

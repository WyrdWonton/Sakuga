/** the vendored official shader files, each its own lazily loaded chunk. Generated list. */
export const SHADER_FILES: Record<string, () => Promise<{ default: string }>> = {
  Anime4K_AutoDownscalePre_x2: () => import('./glsl/Anime4K_AutoDownscalePre_x2.glsl?raw'),
  Anime4K_AutoDownscalePre_x4: () => import('./glsl/Anime4K_AutoDownscalePre_x4.glsl?raw'),
  Anime4K_Clamp_Highlights: () => import('./glsl/Anime4K_Clamp_Highlights.glsl?raw'),
  Anime4K_Restore_CNN_M: () => import('./glsl/Anime4K_Restore_CNN_M.glsl?raw'),
  Anime4K_Restore_CNN_S: () => import('./glsl/Anime4K_Restore_CNN_S.glsl?raw'),
  Anime4K_Restore_CNN_Soft_M: () => import('./glsl/Anime4K_Restore_CNN_Soft_M.glsl?raw'),
  Anime4K_Restore_CNN_Soft_S: () => import('./glsl/Anime4K_Restore_CNN_Soft_S.glsl?raw'),
  Anime4K_Restore_CNN_Soft_VL: () => import('./glsl/Anime4K_Restore_CNN_Soft_VL.glsl?raw'),
  Anime4K_Restore_CNN_VL: () => import('./glsl/Anime4K_Restore_CNN_VL.glsl?raw'),
  Anime4K_Upscale_CNN_x2_M: () => import('./glsl/Anime4K_Upscale_CNN_x2_M.glsl?raw'),
  Anime4K_Upscale_CNN_x2_S: () => import('./glsl/Anime4K_Upscale_CNN_x2_S.glsl?raw'),
  Anime4K_Upscale_CNN_x2_VL: () => import('./glsl/Anime4K_Upscale_CNN_x2_VL.glsl?raw'),
  Anime4K_Upscale_Denoise_CNN_x2_M: () => import('./glsl/Anime4K_Upscale_Denoise_CNN_x2_M.glsl?raw'),
  Anime4K_Upscale_Denoise_CNN_x2_S: () => import('./glsl/Anime4K_Upscale_Denoise_CNN_x2_S.glsl?raw'),
  Anime4K_Upscale_Denoise_CNN_x2_VL: () => import('./glsl/Anime4K_Upscale_Denoise_CNN_x2_VL.glsl?raw'),
};

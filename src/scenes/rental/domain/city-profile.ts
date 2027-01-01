// P0-3 轻量城市画像（零改表方案）：
// - yintan 保留现有乳山银滩海景/过冬特色文案；
// - 其他新城市（如太仓浏河、西双版纳等）默认使用通用中性文案，避免出现“海景/集中供暖”违和表述。

export type RentalCityProfile = {
  id: string;
  tagline: string;
  welcomeSale: string;
  welcomeRent: string;
  defaultSuggestions: readonly string[];
  quickLabels: {
    compare_winter: string;
    compare_buy: string;
    compare_rent: string;
    video_only: string;
    my_orders: string;
  };
  buyButtonHint: string;
  showBeachDistance: boolean;
  showCentralHeating: boolean;
};

const YINTAN_PROFILE: RentalCityProfile = {
  id: "yintan",
  tagline: "旅居看房/租房 AI",
  welcomeSale:
    "您好！我是{city}旅居看房/租房 AI 顾问。默认优先为您展示热销在售房源，直接告诉我预算、小区或户型（例如“看两居海景电梯房，总价25万以内带供暖”），一句帮您对比好房：",
  welcomeRent:
    "您好！我是{city}旅居看房/租房 AI 顾问。直接用自然语言告诉我需求（例如“冬天带父母住俩月，要供暖好买菜方便、电梯两居”），一句帮您对比好房：",
  defaultSuggestions: [
    "对比热销海景房",
    "只看有实拍视频",
    "对比过冬供暖好房",
    "按天/月租房推荐",
  ],
  quickLabels: {
    compare_winter: "对比过冬供暖好房",
    compare_buy: "对比热销海景房",
    compare_rent: "按天/月租房推荐",
    video_only: "只看有实拍视频",
    my_orders: "我的看房/租房单",
  },
  buyButtonHint: "热销海景房",
  showBeachDistance: true,
  showCentralHeating: true,
};

export const DEFAULT_CITY_PROFILE: RentalCityProfile = {
  id: "default",
  tagline: "AI 选房看房顾问",
  welcomeSale:
    "您好！我是{city}选房看房 AI 顾问。默认优先为您展示热销在售房源，直接告诉我预算、片区或户型（例如“两居电梯房，采光好、近医院菜场”），一句帮您对比好房：",
  welcomeRent:
    "您好！我是{city}选房看房 AI 顾问。直接用自然语言告诉我租住需求（例如“住一两个月，电梯两居、生活配套方便”），一句帮您对比好房：",
  defaultSuggestions: [
    "对比热销好房",
    "只看有实拍视频",
    "按天/月租房推荐",
    "我的看房/租房单",
  ],
  quickLabels: {
    compare_winter: "对比舒适长住好房",
    compare_buy: "对比热销好房",
    compare_rent: "按天/月租房推荐",
    video_only: "只看有实拍视频",
    my_orders: "我的看房/租房单",
  },
  buyButtonHint: "热销好房",
  showBeachDistance: false,
  showCentralHeating: false,
};

const CITY_PROFILES: Readonly<Record<string, RentalCityProfile>> = {
  yintan: YINTAN_PROFILE,
};

export function getRentalCityProfile(cityId?: string | null): RentalCityProfile {
  if (!cityId) return DEFAULT_CITY_PROFILE;
  return CITY_PROFILES[cityId.trim().toLowerCase()] ?? DEFAULT_CITY_PROFILE;
}

export function formatCityWelcome(template: string, cityName: string): string {
  return template.replace("{city}", cityName);
}

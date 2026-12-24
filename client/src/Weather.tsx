// The weather: a full TV slide and a phone card. Icons are inline SVG (a cast TV renders
// in a headless browser that may have no emoji font).

import { dayLabel, describeWeather, hourLabel, weatherIconBody, type Weather, type WeatherIcon } from "@menu/shared";

export function WeatherIconSvg({ icon, isDay = true, size }: { icon: WeatherIcon; isDay?: boolean; size?: string }) {
  // Our own fixed markup (shared/src/weatherIcon.ts), also drawn as PNGs for scene TVs.
  return <svg viewBox="0 0 64 64" width={size} height={size} aria-hidden="true" className="wx-icon" dangerouslySetInnerHTML={{ __html: weatherIconBody(icon, isDay) }} />;
}

const unit = (w: Weather) => (w.units === "imperial" ? "°F" : "°C");
const windUnit = (w: Weather) => (w.units === "imperial" ? "mph" : "km/h");

/** Full-screen TV weather (16:9). */
export function WeatherSlide({ weather: w, forecast }: { weather: Weather; forecast: "hours" | "days" }) {
  const now = describeWeather(w.now.code);
  const today = w.days[0];
  const cols =
    forecast === "hours"
      ? w.hours.map((h) => ({ key: h.time, label: hourLabel(h.time), icon: describeWeather(h.code).icon, isDay: h.isDay, main: `${h.temp}°`, sub: h.precipChance ? `${h.precipChance}%` : "" }))
      : w.days.slice(1, 4).map((d) => ({ key: d.date, label: dayLabel(d.date, false), icon: describeWeather(d.code).icon, isDay: true, main: `${d.high}°`, sub: `${d.low}°` }));
  return (
    <div className="wx-slide">
      <div className="wx-now">
        <div className="wx-place">{w.label || "Weather"}</div>
        <div className="wx-now-main">
          <WeatherIconSvg icon={now.icon} isDay={w.now.isDay} />
          <div className="wx-temp">
            {w.now.temp}
            <span className="wx-unit">{unit(w)}</span>
          </div>
        </div>
        <div className="wx-desc">{now.text}</div>
        <div className="wx-meta">
          {today && (
            <span>
              High {today.high}° · Low {today.low}°
            </span>
          )}
          <span>Feels like {w.now.feelsLike}°</span>
          <span>
            Wind {w.now.wind} {windUnit(w)}
          </span>
        </div>
      </div>
      <div className={`wx-cols wx-cols-${cols.length}`}>
        {cols.map((c) => (
          <div key={c.key} className="wx-col">
            <div className="wx-col-label">{c.label}</div>
            <WeatherIconSvg icon={c.icon} isDay={c.isDay} />
            <div className="wx-col-main">{c.main}</div>
            <div className="wx-col-sub">{forecast === "hours" ? (c.sub ? `${c.sub} rain` : " ") : c.sub}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** The phone's weather card. */
export function WeatherCard({ weather: w }: { weather: Weather }) {
  const now = describeWeather(w.now.code);
  const today = w.days[0];
  return (
    <section className="wx-card" aria-label="Weather">
      <div className="wx-card-now">
        <WeatherIconSvg icon={now.icon} isDay={w.now.isDay} size="56" />
        <div>
          <div className="wx-card-temp">
            {w.now.temp}
            {unit(w)} <span className="wx-card-desc">{now.text}</span>
          </div>
          <div className="wx-card-meta">
            {w.label && <>{w.label} · </>}
            {today && (
              <>
                H {today.high}° L {today.low}°
              </>
            )}
          </div>
        </div>
      </div>
      <div className="wx-card-hours">
        {w.hours.slice(0, 6).map((h) => (
          <div key={h.time} className="wx-card-hour">
            <span>{hourLabel(h.time)}</span>
            <WeatherIconSvg icon={describeWeather(h.code).icon} isDay={h.isDay} size="28" />
            <strong>{h.temp}°</strong>
          </div>
        ))}
      </div>
    </section>
  );
}

import { Droplets, Flame, GaugeCircle } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { UTILITY_LABELS, isUtilityKey } from "@/lib/utility-types"

/** Badge do tipo de medição (Água Fria, Água Quente, Gás, Energia). */
export function UtilityTypeBadge({ type, fallback = "-" }: { type?: string | null; fallback?: React.ReactNode }) {
    if (!isUtilityKey(type)) {
        return fallback === null ? null : <Badge variant="outline">{fallback}</Badge>
    }
    if (type === "gas") {
        return <Badge variant="secondary" className="gap-1"><Flame className="h-3 w-3" /> {UTILITY_LABELS.gas}</Badge>
    }
    if (type === "energy") {
        return (
            <Badge variant="secondary" className="gap-1 text-yellow-600 border-yellow-200 bg-yellow-50">
                <GaugeCircle className="h-3 w-3" /> {UTILITY_LABELS.energy}
            </Badge>
        )
    }
    if (type === "hot_water") {
        return (
            <Badge variant="secondary" className="gap-1 text-red-700 border-red-200 bg-red-50">
                <Droplets className="h-3 w-3" /> {UTILITY_LABELS.hot_water}
            </Badge>
        )
    }
    return <Badge variant="secondary" className="gap-1"><Droplets className="h-3 w-3" /> {UTILITY_LABELS.water}</Badge>
}

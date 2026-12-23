import React from 'react';
import {
  Platform,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
import {
  Bell,
  ChevronLeft,
  Crown,
  Heart,
  HeartHandshake,
  Lock,
  MessageCircle,
  Search,
  ShieldCheck,
  Sparkles,
  Users,
} from 'lucide-react-native';

interface MatrimonySubscriptionGateProps {
  mode?: 'member' | 'admin';
  churchName?: string;
  onBack?: () => void;
}

const MATRIMONY_FEATURES = [
  {
    icon: ShieldCheck,
    title: 'Church-Verified Profiles',
    description: 'Every member profile is verified with authentic church membership & moderation.',
    color: '#059669',
    bg: '#ECFDF5',
  },
  {
    icon: Users,
    title: 'Smart Partner Matching',
    description: 'Discover compatible Christian matches with rich preference & denomination filters.',
    color: '#1a2d5a',
    bg: '#EFF6FF',
  },
  {
    icon: Heart,
    title: 'Interests & Shortlists',
    description: 'Send, accept, or manage marriage interests and save shortlisted profiles privately.',
    color: '#DC2626',
    bg: '#FEF2F2',
  },
  {
    icon: Lock,
    title: 'Photo & Contact Privacy',
    description: 'Members control who can view their photos and contact details with request approvals.',
    color: '#7C3AED',
    bg: '#F5F3FF',
  },
  {
    icon: MessageCircle,
    title: 'Private E2EE Chat',
    description: 'Safe, end-to-end encrypted messaging once an interest is mutually accepted.',
    color: '#0284C7',
    bg: '#F0F9FF',
  },
  {
    icon: Bell,
    title: 'Daily & Weekly Match Digests',
    description: 'Automated push notifications for new compatible matches and activity updates.',
    color: '#D97706',
    bg: '#FFFBEB',
  },
  {
    icon: Search,
    title: 'Profile ID & Advanced Search',
    description: 'Search directly by Matrimony Profile ID, education, location, and mother tongue.',
    color: '#0F766E',
    bg: '#F0FDFA',
  },
  {
    icon: Sparkles,
    title: 'Admin Moderation & Plans',
    description: 'Centralized approval workflow, abuse reporting, and flexible membership plans.',
    color: '#B45309',
    bg: '#FEF3C7',
  },
];

export default function MatrimonySubscriptionGate({
  mode = 'member',
  churchName,
  onBack,
}: MatrimonySubscriptionGateProps) {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<any>();

  const handleBack = () => {
    if (onBack) {
      onBack();
      return;
    }
    if (navigation?.canGoBack?.()) {
      navigation.goBack();
    }
  };

  const handleOpenSubscription = () => {
    try {
      navigation.navigate('Subscription');
    } catch {
      // Non-fatal if route isn't reachable from nested navigator
    }
  };

  return (
    <View style={styles.container}>
      <StatusBar barStyle="light-content" backgroundColor="#1a2d5a" />

      {/* Standardized Navy Hero Header */}
      <View style={[styles.hero, { paddingTop: Math.max(insets.top, 8) + 8 }]}>
        <View style={styles.heroRow}>
          <TouchableOpacity
            onPress={handleBack}
            style={styles.backRow}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
          >
            <ChevronLeft size={20} color="#fff" style={{ marginLeft: -6, marginRight: 2 }} />
            <Text style={styles.backTxt}>Back</Text>
          </TouchableOpacity>
          <Text style={styles.heroDivider}>|</Text>
          <Text style={styles.heroTitle} numberOfLines={1} adjustsFontSizeToFit>
            We Christian Matrimony
          </Text>
        </View>
      </View>

      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[styles.scrollContent, { paddingBottom: Math.max(insets.bottom + 28, 36) }]}
      >
        {/* Lock Banner Card */}
        <View style={styles.bannerCard}>
          <View style={styles.bannerAccentBar} />
          <View style={styles.bannerIconWrap}>
            <HeartHandshake size={32} color="#1a2d5a" strokeWidth={2} />
            <View style={styles.lockPill}>
              <Lock size={12} color="#FFFFFF" strokeWidth={2.6} />
            </View>
          </View>

          <Text style={styles.bannerTitle}>Subscription Required</Text>
          <Text style={styles.bannerSub}>
            {churchName ? `${churchName} has` : 'Your church has'} not activated the{' '}
            <Text style={styles.bannerBold}>We Christian Matrimony</Text> subscription yet. You can preview all features below—full access unlocks immediately after your church completes payment.
          </Text>

          <View style={styles.statusChip}>
            <Crown size={14} color="#B45309" />
            <Text style={styles.statusChipTxt}>
              {mode === 'admin'
                ? 'Church License: Not Active'
                : 'Available After Church Subscription'}
            </Text>
          </View>
        </View>

        {/* Feature Preview List */}
        <Text style={styles.sectionHeading}>Included Matrimony Features</Text>
        <Text style={styles.sectionSub}>
          Preview what your church members unlock with an active Matrimony license.
        </Text>

        <View style={styles.featuresList}>
          {MATRIMONY_FEATURES.map((feat, idx) => {
            const Icon = feat.icon;
            return (
              <View key={`mat_feat_${idx}`} style={styles.featureCard}>
                <View style={[styles.featureIconBox, { backgroundColor: feat.bg }]}>
                  <Icon size={20} color={feat.color} strokeWidth={2.2} />
                </View>
                <View style={styles.featureTextWrap}>
                  <Text style={styles.featureTitle}>{feat.title}</Text>
                  <Text style={styles.featureDesc}>{feat.description}</Text>
                </View>
                <View style={styles.featureLockBadge}>
                  <Lock size={13} color="#64748B" />
                </View>
              </View>
            );
          })}
        </View>

        {/* CTA Footer */}
        <View style={styles.ctaBox}>
          {mode === 'admin' ? (
            <TouchableOpacity
              style={styles.primaryBtn}
              onPress={handleOpenSubscription}
              activeOpacity={0.85}
            >
              <Crown size={17} color="#1a2d5a" />
              <Text style={styles.primaryBtnTxt}>Activate Matrimony Subscription</Text>
            </TouchableOpacity>
          ) : (
            <View style={styles.memberNotice}>
              <Text style={styles.memberNoticeTxt}>
                Please ask your church pastor or admin to subscribe to We Christian Matrimony to unlock these features for your congregation.
              </Text>
            </View>
          )}

          <TouchableOpacity
            style={styles.secondaryBtn}
            onPress={handleBack}
            activeOpacity={0.8}
          >
            <Text style={styles.secondaryBtnTxt}>Go Back</Text>
          </TouchableOpacity>
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#EDE8DC',
  },
  hero: {
    backgroundColor: '#1a2d5a',
    borderBottomLeftRadius: 18,
    borderBottomRightRadius: 18,
    paddingHorizontal: 16,
    paddingBottom: 14,
    marginBottom: 8,
  },
  heroRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  backRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  backTxt: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '600',
  },
  heroDivider: {
    color: '#FFFFFF',
    fontSize: 20,
    opacity: 0.4,
    marginHorizontal: 8,
  },
  heroTitle: {
    color: '#FFFFFF',
    fontSize: 19,
    fontFamily: Platform.OS === 'ios' ? 'Georgia' : 'serif',
    fontWeight: '600',
    letterSpacing: -0.4,
    flexShrink: 1,
  },
  scrollContent: {
    padding: 16,
  },
  bannerCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 20,
    padding: 20,
    alignItems: 'center',
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: 'rgba(26,45,90,0.09)',
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.08,
    shadowRadius: 16,
    elevation: 4,
    marginBottom: 20,
  },
  bannerAccentBar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: 5,
    backgroundColor: '#C9A84C',
  },
  bannerIconWrap: {
    width: 68,
    height: 68,
    borderRadius: 34,
    backgroundColor: '#EFF6FF',
    borderWidth: 2,
    borderColor: '#BFDBFE',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 6,
    marginBottom: 12,
  },
  lockPill: {
    position: 'absolute',
    bottom: -2,
    right: -2,
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: '#1a2d5a',
    borderWidth: 2,
    borderColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  bannerTitle: {
    fontSize: 20,
    fontWeight: '800',
    fontFamily: Platform.OS === 'ios' ? 'Georgia' : 'serif',
    color: '#1a2d5a',
    textAlign: 'center',
    marginBottom: 6,
  },
  bannerSub: {
    fontSize: 13.5,
    color: '#475569',
    textAlign: 'center',
    lineHeight: 20,
    marginBottom: 14,
  },
  bannerBold: {
    fontWeight: '700',
    color: '#0F172A',
  },
  statusChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#FEF3C7',
    borderColor: '#FDE68A',
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
  },
  statusChipTxt: {
    fontSize: 12,
    fontWeight: '800',
    color: '#92400E',
  },
  sectionHeading: {
    fontSize: 17,
    fontWeight: '800',
    color: '#1a2d5a',
    marginBottom: 2,
  },
  sectionSub: {
    fontSize: 12.5,
    color: '#64748B',
    marginBottom: 12,
  },
  featuresList: {
    gap: 10,
    marginBottom: 20,
  },
  featureCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 13,
    borderWidth: 1,
    borderColor: 'rgba(26,45,90,0.08)',
    opacity: 0.92,
  },
  featureIconBox: {
    width: 42,
    height: 42,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
  },
  featureTextWrap: {
    flex: 1,
    paddingRight: 8,
  },
  featureTitle: {
    fontSize: 14.5,
    fontWeight: '700',
    color: '#0F172A',
    marginBottom: 2,
  },
  featureDesc: {
    fontSize: 12,
    color: '#64748B',
    lineHeight: 17,
  },
  featureLockBadge: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: '#F1F5F9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  ctaBox: {
    gap: 10,
  },
  primaryBtn: {
    backgroundColor: '#C9A84C',
    borderRadius: 14,
    paddingVertical: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    shadowColor: '#C9A84C',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 4,
  },
  primaryBtnTxt: {
    color: '#1a2d5a',
    fontSize: 14.5,
    fontWeight: '800',
  },
  memberNotice: {
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 14,
    borderWidth: 1,
    borderColor: '#CBD5E1',
  },
  memberNoticeTxt: {
    fontSize: 13,
    color: '#334155',
    textAlign: 'center',
    lineHeight: 19,
    fontWeight: '600',
  },
  secondaryBtn: {
    backgroundColor: '#1a2d5a',
    borderRadius: 14,
    paddingVertical: 13,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryBtnTxt: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
  },
});

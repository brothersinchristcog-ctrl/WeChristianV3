import React from 'react';
import {
  Modal,
  Platform,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { CheckCircle2, HelpCircle, Trash2 } from 'lucide-react-native';

export interface JobCircleSuccessDetail {
  label: string;
  value: string;
}

interface JobCircleSuccessModalProps {
  visible: boolean;
  title: string;
  message: string;
  buttonText?: string;
  cancelText?: string;
  variant?: 'success' | 'danger' | 'confirm';
  details?: JobCircleSuccessDetail[];
  onClose: () => void;
  onCancel?: () => void;
}

export default function JobCircleSuccessModal({
  visible,
  title,
  message,
  buttonText = 'Done',
  cancelText,
  variant = 'success',
  details,
  onClose,
  onCancel,
}: JobCircleSuccessModalProps) {
  const isDanger = variant === 'danger';
  const isConfirm = variant === 'confirm';
  const accentColor = isDanger ? '#DC2626' : isConfirm ? '#1a2d5a' : '#059669';
  const badgeBg = isDanger ? '#FEE2E2' : isConfirm ? '#EFF6FF' : '#ECFDF5';
  const badgeRing = isDanger ? '#FECACA' : isConfirm ? '#BFDBFE' : '#A7F3D0';
  const showDualButtons = Boolean(onCancel && cancelText);

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <View style={styles.overlay}>
        <View style={styles.card}>
          <View style={styles.topAccentBar} />

          <View style={[styles.iconCircle, { backgroundColor: badgeBg, borderColor: badgeRing }]}>
            {isDanger ? (
              <Trash2 size={30} color={accentColor} strokeWidth={2.2} />
            ) : isConfirm ? (
              <HelpCircle size={30} color={accentColor} strokeWidth={2.2} />
            ) : (
              <CheckCircle2 size={32} color={accentColor} strokeWidth={2.2} />
            )}
          </View>

          <Text style={styles.title}>{title}</Text>
          <Text style={styles.message}>{message}</Text>

          {Array.isArray(details) && details.length > 0 && (
            <View style={styles.detailsBox}>
              {details.map((item, idx) => (
                <View
                  key={`${item.label}_${idx}`}
                  style={[
                    styles.detailRow,
                    idx < details.length - 1 && styles.detailRowBorder,
                  ]}
                >
                  <Text style={styles.detailLabel}>{item.label}</Text>
                  <Text style={styles.detailValue} numberOfLines={2}>
                    {item.value}
                  </Text>
                </View>
              ))}
            </View>
          )}

          {showDualButtons ? (
            <View style={styles.dualBtnRow}>
              <TouchableOpacity
                style={styles.cancelBtn}
                onPress={onCancel}
                activeOpacity={0.8}
              >
                <Text style={styles.cancelBtnTxt}>{cancelText}</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.primaryBtn, styles.dualPrimaryBtn, isDanger && { backgroundColor: '#DC2626', shadowColor: '#DC2626' }]}
                onPress={onClose}
                activeOpacity={0.85}
              >
                <Text style={styles.primaryBtnTxt}>{buttonText}</Text>
              </TouchableOpacity>
            </View>
          ) : (
            <TouchableOpacity
              style={[styles.primaryBtn, isDanger && { backgroundColor: '#DC2626', shadowColor: '#DC2626' }]}
              onPress={onClose}
              activeOpacity={0.85}
            >
              <Text style={styles.primaryBtnTxt}>{buttonText}</Text>
            </TouchableOpacity>
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.58)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  card: {
    width: '100%',
    maxWidth: 380,
    backgroundColor: '#FFFFFF',
    borderRadius: 24,
    paddingHorizontal: 22,
    paddingTop: 26,
    paddingBottom: 22,
    alignItems: 'center',
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: 'rgba(26, 45, 90, 0.1)',
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 12 },
    shadowOpacity: 0.22,
    shadowRadius: 24,
    elevation: 12,
  },
  topAccentBar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: 5,
    backgroundColor: '#C9A84C',
  },
  iconCircle: {
    width: 68,
    height: 68,
    borderRadius: 34,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 14,
  },
  title: {
    fontSize: 20,
    fontWeight: '800',
    fontFamily: Platform.OS === 'ios' ? 'Georgia' : 'serif',
    color: '#1a2d5a',
    textAlign: 'center',
    marginBottom: 8,
  },
  message: {
    fontSize: 14,
    color: '#475569',
    textAlign: 'center',
    lineHeight: 20,
    marginBottom: 16,
  },
  detailsBox: {
    width: '100%',
    backgroundColor: '#F8FAFC',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    paddingHorizontal: 14,
    paddingVertical: 6,
    marginBottom: 18,
  },
  detailRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 8,
    gap: 12,
  },
  detailRowBorder: {
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
  },
  detailLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: '#64748B',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  detailValue: {
    flex: 1,
    textAlign: 'right',
    fontSize: 13.5,
    fontWeight: '700',
    color: '#0F172A',
  },
  primaryBtn: {
    width: '100%',
    backgroundColor: '#1a2d5a',
    borderRadius: 14,
    paddingVertical: 14,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#1a2d5a',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25,
    shadowRadius: 8,
    elevation: 4,
  },
  primaryBtnTxt: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '800',
    letterSpacing: 0.3,
  },
  dualBtnRow: {
    width: '100%',
    flexDirection: 'row',
    gap: 10,
  },
  dualPrimaryBtn: {
    flex: 1,
  },
  cancelBtn: {
    flex: 1,
    backgroundColor: '#F1F5F9',
    borderRadius: 14,
    paddingVertical: 14,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: '#CBD5E1',
  },
  cancelBtnTxt: {
    color: '#334155',
    fontSize: 15,
    fontWeight: '700',
  },
});
